import { metaChatPath, type StageProgress } from "./protocol";

const composerSelector = 'textarea, [contenteditable="true"]:not([contenteditable="true"] [contenteditable="true"])';
const composerLabel = /ask meta ai|message meta ai|ถาม meta ai|ส่งข้อความถึง meta ai|describe (?:your|the) (?:video|animation)/i;
const sendLabel = /^(send(?: message| prompt)?|submit(?: prompt)?|generate(?: video)?|create video|ส่ง(?:ข้อความ)?|สร้างวิดีโอ)$/i;
const attachLabel = /attach|add (?:a |an )?(?:files?|photos?|images?|media|attachment)|upload|แนบ|อัปโหลด/i;
const attachmentLabel = /remove (?:file|image|photo|attachment|media)|ลบ(?:ไฟล์|รูป|ภาพ)|นำ(?:ไฟล์|รูป|ภาพ)ออก/i;
const addAttachmentLabel = /^(?:add attachment|แนบไฟล์|เพิ่มไฟล์แนบ)$/i;
const uploadHeading = /^(?:add media and files|เพิ่มสื่อและไฟล์)$/i;
const dropZoneLabel = /click to browse,? or drag and drop here|คลิกเพื่อเรียกดู.*ลากและวาง/i;
const inlineImageSelector = '[data-inline-image-id][data-lexical-decorator="true"]';

function label(element: Element) {
  return ["aria-label", "aria-placeholder", "data-placeholder", "placeholder", "title"]
    .map((attribute) => element.getAttribute(attribute) ?? "").join(" ").trim();
}

function hasSendLabel(element: HTMLElement) {
  return element.dataset.testid === "composer-send-button"
    || [element.getAttribute("aria-label"), element.getAttribute("title"), element.textContent]
    .some((value) => value && sendLabel.test(value.trim()));
}

function visible(element: HTMLElement) {
  return element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible"
    && !element.closest('[inert], [aria-hidden="true"]');
}

function inputs(scope: ParentNode) {
  return Array.from(scope.querySelectorAll<HTMLInputElement>('input[type="file"]:not(:disabled)'))
    .filter((input) => !input.accept || /image|\.(?:png|jpg|jpeg|webp)/i.test(input.accept));
}

function buttons(scope: ParentNode) {
  return Array.from(scope.querySelectorAll<HTMLElement>('button, [role="button"]')).filter(visible);
}

function findComposer() {
  const all = Array.from(document.querySelectorAll<HTMLElement>(composerSelector))
    .filter((element) => visible(element) && !element.matches(':disabled, [readonly], [aria-readonly="true"]'));
  const identified = all.filter((element) => element.matches('[data-testid="composer-input"]'));
  if (identified.length) return identified.length === 1 ? identified[0] : undefined;
  const labeled = all.filter((element) => composerLabel.test(label(element)));
  if (labeled.length === 1) return labeled[0];
  if (labeled.length > 1) return undefined;
  const main = all.filter((element) => element.closest("main, [role=main], form") && (
    element.matches('textarea, [role="textbox"], [data-lexical-editor="true"]')
    || !element.closest('aside, [role="search"], [role="dialog"]')
  ));
  return main.length === 1 ? main[0] : undefined;
}

function findScope(composer: HTMLElement) {
  let current = composer.parentElement;
  let fallback = current;
  for (let level = 0; current && level < 8; level++, current = current.parentElement) {
    if (current.matches("body, html, main, [role=main]")) break;
    if (current.querySelectorAll(composerSelector).length > 1) break;
    if (level < 4) fallback = current;
    const controls = buttons(current);
    if (inputs(current).length || (controls.some(hasSendLabel)
      && controls.some((button) => attachLabel.test(label(button))))) return current;
    if (current.matches("form")) return current;
  }
  return fallback ?? composer;
}

const textOf = (composer: HTMLElement) => composer instanceof HTMLTextAreaElement ? composer.value : composer.innerText;
const normalize = (text: string) => text.replace(/\r\n/g, "\n").replace(/\u00a0/g, " ").trim();
const comparablePrompt = (text: string) => normalize(text).replace(/\n{2,}/g, "\n");
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 120));

function attachments(scope: HTMLElement, name?: string) {
  return new Set(Array.from(scope.querySelectorAll<HTMLElement>(`${inlineImageSelector}, img, button, [role=button], [title], [aria-label]`))
    .filter((element) => visible(element) && (
      element.matches(inlineImageSelector)
      || (element instanceof HTMLImageElement && (
        /^(blob:|data:image\/)/.test(element.currentSrc || element.src)
        || (element.hasAttribute("src") && element.clientWidth >= 30 && element.clientHeight >= 30)
      ))
      || attachmentLabel.test(label(element))
      || (!!name && [element.getAttribute("alt"), element.getAttribute("title"), element.getAttribute("aria-label")].includes(name))
    )));
}

function findUploadDialog() {
  const headings = Array.from(document.querySelectorAll<HTMLElement>('h1, h2, h3, [role="heading"]'))
    .filter((heading) => visible(heading) && uploadHeading.test(heading.textContent?.trim() ?? ""));
  if (headings.length !== 1) return;

  let scope = headings[0].parentElement;
  for (let level = 0; scope && level < 7 && !scope.matches("body, html, main"); level++, scope = scope.parentElement) {
    const dropZones = buttons(scope).filter((button) => dropZoneLabel.test(label(button)) || dropZoneLabel.test(button.textContent ?? ""));
    if (dropZones.length === 1) return { scope: headings[0].closest<HTMLElement>('[role="dialog"], dialog') ?? scope, dropZone: dropZones[0] };
  }
}

function setFileInput(input: HTMLInputElement, transfer: DataTransfer) {
  input.files = transfer.files;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

async function attachImage(composer: HTMLElement, scope: HTMLElement, file: File) {
  const transfer = new DataTransfer();
  transfer.items.add(file);
  const composerInputs = inputs(scope);
  const openers = buttons(scope).filter((button) => addAttachmentLabel.test(label(button)));
  if (openers.length === 1) {
    openers[0].click();
    for (let attempt = 0; attempt < 25; attempt++) {
      const dialog = findUploadDialog();
      if (dialog) {
        // Meta AI renders its modal in a portal while the native input stays in the composer.
        const fileInputs = [...new Set([...composerInputs.filter((input) => input.isConnected), ...inputs(dialog.scope)])];
        if (fileInputs.length === 1) setFileInput(fileInputs[0], transfer);
        else {
          for (const type of ["dragenter", "dragover", "drop"]) {
            dialog.dropZone.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
          }
        }
        return;
      }
      await pause();
    }
    throw new Error("เปิดหน้าต่างแนบไฟล์ของ Meta AI ไม่สำเร็จ ลองกด + ที่ช่องแชตเพื่อเลือกไฟล์");
  }

  if (composerInputs.length === 1) {
    setFileInput(composerInputs[0], transfer);
  } else {
    composer.focus();
    composer.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }));
  }
}

function fillPrompt(composer: HTMLElement, prompt: string) {
  composer.focus();
  if (composer instanceof HTMLTextAreaElement) {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(composer, prompt);
    composer.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: prompt }));
  } else {
    const selection = document.getSelection();
    if (selection) {
      const end = document.createRange();
      end.selectNodeContents(composer);
      end.collapse(false);
      selection.removeAllRanges();
      selection.addRange(end);
    }
    if (composer.matches('[data-lexical-editor="true"]')) {
      const clipboard = new DataTransfer();
      clipboard.setData("text/plain", prompt);
      const paste = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: clipboard });
      if (!composer.dispatchEvent(paste) || normalize(textOf(composer))) return;
      const caret = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
      if (caret && composer.contains(caret.startContainer)) {
        const target = new StaticRange({
          startContainer: caret.startContainer, startOffset: caret.startOffset,
          endContainer: caret.endContainer, endOffset: caret.endOffset,
        });
        const beforeInput = new InputEvent("beforeinput", {
          bubbles: true, cancelable: true, inputType: "insertText", data: prompt, targetRanges: [target],
        });
        if (!composer.dispatchEvent(beforeInput) || normalize(textOf(composer))) return;
      }
    }
    document.execCommand("insertText", false, prompt);
  }
}

function singleAttachment(composer: HTMLElement) {
  const found = [...attachments(findScope(composer))];
  const inline = found.filter((element) => element.matches(inlineImageSelector));
  const images = found.filter((element) => element instanceof HTMLImageElement);
  if (inline.length > 1 || images.length > 1 || (!inline.length && !images.length)) return;
  const image = inline[0]?.querySelector("img") ?? images[0] as HTMLImageElement | undefined;
  const name = [image?.alt, inline[0]?.getAttribute("aria-label"), inline[0]?.title]
    .map((value) => value?.trim().replace(/^(?:open|เปิด)\s+/i, ""))
    .find((value) => value && /\.(?:png|jpe?g|webp)$/i.test(value));
  return { name };
}

async function fillAttachedPrompt(composer: HTMLElement, prompt: string, fileName: string, requireName = false) {
  const existing = comparablePrompt(textOf(composer));
  if (existing && existing !== comparablePrompt(prompt)) {
    throw new Error("ภาพปรากฏแล้ว แต่ช่องกรอกมีข้อความอยู่ กรุณาตรวจช่องกรอกก่อนวางพรอมต์");
  }
  if (!existing) fillPrompt(composer, prompt);
  for (let attempt = 0; attempt < 20; attempt++) {
    const live = findComposer();
    const attached = live && singleAttachment(live);
    if (live && attached && (attached.name ? attached.name.toLowerCase() === fileName.toLowerCase() : !requireName)
      && comparablePrompt(textOf(live)) === comparablePrompt(prompt)) return;
    await pause();
  }
  throw new Error("ยืนยันภาพและพรอมต์หลังวางไม่ได้ ภาพอาจแนบอยู่แล้ว ลองรันต่อหรือตรวจช็อตใน Meta AI");
}

export async function stageExistingAttachment(prompt: string, fileName: string) {
  const composer = findComposer();
  if (!composer) throw new Error("เปิดช่องแชต Meta AI หลังจากเลือกไฟล์");
  const attached = singleAttachment(composer);
  if (!attached) throw new Error("แนบภาพของช็อตนี้เพียงหนึ่งภาพบน Meta AI ก่อน แล้วกดใช้ภาพที่แนบแล้ว");
  const uploadedName = attached.name;
  if (uploadedName && uploadedName.toLowerCase() !== fileName.toLowerCase()) {
    throw new Error(`ภาพที่แนบคือ ${uploadedName} กรุณาเลือก ${fileName} สำหรับช็อตนี้`);
  }
  await fillAttachedPrompt(composer, prompt, fileName);
}

export function verifyStagedDraft(prompt: string, fileName: string) {
  const composer = findComposer();
  const images = composer ? [...attachments(findScope(composer))].filter((element): element is HTMLImageElement => element instanceof HTMLImageElement) : [];
  if (!composer || comparablePrompt(textOf(composer)) !== comparablePrompt(prompt)
    || images.length !== 1 || images[0].alt.trim().toLowerCase() !== fileName.toLowerCase()) {
    throw new Error("ยืนยันร่างเดิมใน Meta AI ไม่ได้ ตรวจแชตแล้วเลือกบันทึกว่าส่งแล้ว หรือบันทึกพรอมต์และเข้าคิวใหม่");
  }
}

function composerControl(composer: HTMLElement, predicate: (button: HTMLElement) => boolean) {
  let scope = composer.parentElement;
  for (let depth = 0; scope && depth < 16 && !scope.matches("body, html, main, [role=main]"); depth++, scope = scope.parentElement) {
    if (Array.from(scope.querySelectorAll(composerSelector)).some((element) => element !== composer && visible(element as HTMLElement))) return;
    const candidates = buttons(scope).filter(predicate);
    if (candidates.length) {
      const button = candidates.length === 1 ? candidates[0] : undefined;
      return button && !button.matches(':disabled, [aria-disabled="true"]') ? button : undefined;
    }
  }
}

const sendControl = (composer: HTMLElement) => composerControl(composer, hasSendLabel);

export function isComposerReady() {
  const composer = findComposer();
  if (!composer) return false;
  const stop = composerControl(composer, (button) =>
    [button.getAttribute("aria-label"), button.getAttribute("title"), button.textContent]
      .some((value) => value && /^(?:stop(?: generating| response| generation)?|หยุด(?:สร้างคำตอบ)?)$/i.test(value.trim())));
  return !stop && !findUploadDialog();
}

function chatImageMessages() {
  const composer = findComposer();
  const main = composer?.closest<HTMLElement>("main, [role=main]");
  if (!main || !composer) return { main, messages: [] };
  const scope = findScope(composer);
  const messages = buttons(main).flatMap((button) => {
    if (scope.contains(button)) return [];
    const pattern = /^(?:open|เปิด)\s+(.+\.(?:png|jpe?g|webp))$/i;
    const name = [button.getAttribute("aria-label"), button.getAttribute("title"), button.textContent]
      .map((value) => value?.trim().match(pattern)?.[1]).find(Boolean);
    return name ? [{ button, name: name.toLowerCase() }] : [];
  });
  return { main, messages };
}

export function nextVideoOccurrence(fileName: string) {
  return 1 + chatImageMessages().messages.filter((item) => item.name === fileName.toLowerCase()).length;
}

export function inspectVideoResult(fileName: string, occurrence: number) {
  const chatPath = metaChatPath(location.href);
  const { main, messages } = chatImageMessages();
  const matching = messages.filter((item) => item.name === fileName.toLowerCase());
  const expected = occurrence > 0 ? matching[occurrence - 1] : matching.at(-1);
  const matched = !!chatPath && !!expected && messages.at(-1) === expected;
  if (!matched || !expected || !main) return { matched, ready: false, chatPath };

  const resultControls = buttons(main).filter((button) =>
    (expected.button.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    && !button.matches(':disabled, [aria-disabled="true"]'));
  const matches = (button: HTMLElement, pattern: RegExp) =>
    [button.getAttribute("aria-label"), button.getAttribute("title"), button.textContent]
      .some((value) => value && pattern.test(value.trim()));
  const view = resultControls.find((button) => matches(button, /^(?:view video|ดูวิดีโอ)$/i));
  const ready = !!view && resultControls.some((button) =>
    (view.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    && matches(button, /^(?:download(?: video)?|ดาวน์โหลด(?:วิดีโอ)?)$/i)) && isComposerReady();
  return { matched, ready, chatPath };
}

function attachmentKeys(composer: HTMLElement) {
  const found = [...attachments(findScope(composer))];
  const inline = found.filter((element) => element.matches(inlineImageSelector));
  if (inline.length) return inline.map((element) => element.getAttribute("data-inline-image-id") ?? "");
  return found.filter((element) => element instanceof HTMLImageElement)
    .map((element) => element.getAttribute("src") ?? "");
}

export function watchSubmission(prompt: string) {
  let sendIntent = false;
  let armed = false;
  let armedImages: string[] = [];
  let progress: StageProgress = "waiting";
  const controller = new AbortController();

  function inspect(): StageProgress {
    if (!armed || progress !== "waiting") return progress;
    const composer = findComposer();
    if (!composer) return "waiting";
    const scope = findScope(composer);
    if (!normalize(textOf(composer)) && !attachments(scope).size && !inputs(scope).some((input) => input.files?.length)) {
      progress = sendIntent ? "sent" : "lost";
      controller.abort();
    }
    return progress;
  }

  function onSend(event: MouseEvent | KeyboardEvent) {
    if (!armed || !event.isTrusted || !(event.target instanceof Element)) return;
    const composer = findComposer();
    if (!composer || !normalize(textOf(composer))) return;
    const send = sendControl(composer);
    if (!send) return;
    if (event instanceof KeyboardEvent) {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing && composer.contains(event.target)) sendIntent = true;
    } else if (send.contains(event.target)) {
      sendIntent = true;
    }
  }

  function submit(): StageProgress {
    const status = inspect();
    if (!armed || status !== "waiting" || sendIntent) return status;
    const composer = findComposer();
    if (!composer) return "waiting";
    const currentImages = attachmentKeys(composer);
    if (comparablePrompt(textOf(composer)) !== comparablePrompt(prompt)
      || armedImages.length !== 1 || currentImages.length !== 1 || !armedImages[0] || currentImages[0] !== armedImages[0]) {
      throw new Error("ภาพหรือพรอมต์ใน Meta AI เปลี่ยนไป กรุณาตรวจร่างแล้วกด Send เอง");
    }
    const button = sendControl(composer);
    if (!button) return "waiting";
    sendIntent = true;
    button.click();
    return inspect();
  }

  const options = { capture: true, signal: controller.signal };
  document.addEventListener("click", onSend, options);
  document.addEventListener("keydown", onSend, options);
  return {
    inspect, submit,
    arm() {
      const composer = findComposer();
      armedImages = composer ? attachmentKeys(composer) : [];
      armed = true;
    },
    dispose: () => controller.abort(),
  };
}

export async function stageComposer(file: File, prompt: string) {
  const composer = findComposer();
  if (!composer) throw new Error("ไม่พบช่องกรอกของ Meta AI ลองเปิดแชตใหม่หรือหน้าสร้างวิดีโอ");
  const scope = findScope(composer);
  const existing = attachments(scope, file.name);
  if (existing.size && singleAttachment(composer)?.name?.toLowerCase() === file.name.toLowerCase()) {
    await fillAttachedPrompt(composer, prompt, file.name, true);
    return;
  }
  if (normalize(textOf(composer)) || existing.size || inputs(scope).some((input) => input.files?.length)) {
    throw new Error("ช่องกรอก Meta AI มีข้อความหรือภาพอยู่แล้ว กรุณาใช้ช่องที่ว่างก่อนวางช็อต");
  }

  await attachImage(composer, scope, file);
  for (let attempt = 0; attempt < 100; attempt++) {
    const liveComposer = findComposer();
    if (liveComposer && Array.from(attachments(findScope(liveComposer), file.name)).some((element) => !existing.has(element))) {
      await fillAttachedPrompt(liveComposer, prompt, file.name);
      return;
    }
    await pause();
  }
  throw new Error(`Meta AI ยังไม่แสดง ${file.name} ให้กด + แล้วเลือกไฟล์นี้บน Meta AI จากนั้นกด “ใช้ภาพที่แนบแล้ว” ในแถบข้าง`);
}
