import { inspectVideoResult, isComposerReady, nextVideoOccurrence, stageComposer, stageExistingAttachment, verifyStagedDraft, watchSubmission } from "./meta-composer";
import { extensionApi, isMetaUrl, maxImageBytes, type StageRequest } from "./protocol";

async function stage(request: StageRequest) {
  const { name, type, data } = request.image;
  if (!/^image\/(?:png|jpeg|webp)$/.test(type) || !/^data:[^,]*;base64,/.test(data) || data.length > maxImageBytes * 1.4
    || !request.prompt.trim()) {
    throw new Error("ข้อมูลภาพหรือพรอมต์ใช้ไม่ได้");
  }
  const decoded = atob(data.slice(data.indexOf(",") + 1));
  const bytes = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
  await stageComposer(new File([bytes], name, { type }), request.prompt);
}

let busy = false;
let watched: { token: string; submission: ReturnType<typeof watchSubmission> } | undefined;
const runtime = extensionApi?.runtime;
runtime?.onMessage.addListener((request, sender, respond) => {
  if (sender.id !== runtime?.id || !isMetaUrl(location.href)) return;
  if (request.type === "meta-flow-video") {
    respond({ ok: true, ...inspectVideoResult(request.fileName, request.occurrence) });
    return;
  }
  if (request.type === "meta-flow-ready") {
    respond({ ok: true, ready: isComposerReady() });
    return;
  }
  if (request.type === "meta-flow-progress" || request.type === "meta-flow-submit") {
    try {
      const submission = watched?.token === request.token ? watched.submission : undefined;
      const progress = (request.type === "meta-flow-submit" ? submission?.submit() : submission?.inspect()) ?? "lost";
      respond({ ok: true, progress });
    } catch (error) {
      respond({ ok: false, message: error instanceof Error ? error.message : "ส่งช็อตใน Meta AI ไม่สำเร็จ" });
    }
    return;
  }
  if (request.type !== "meta-flow-stage" && request.type !== "meta-flow-use-attached" && request.type !== "meta-flow-reconnect") return;
  if (busy) {
    respond({ ok: false, message: "กำลังวางช็อตในแท็บนี้" });
    return;
  }
  busy = true;
  const submission = request.type !== "meta-flow-stage" || request.watch ? watchSubmission(request.prompt) : undefined;
  const action = request.type === "meta-flow-stage" ? stage(request) : Promise.resolve().then(() => {
    if (!request.prompt.trim()) throw new Error("กรอกพรอมต์ก่อน");
    if (request.type === "meta-flow-reconnect") verifyStagedDraft(request.prompt, request.fileName);
    else return stageExistingAttachment(request.prompt, request.fileName);
  });
  void action.then(
    () => {
      watched?.submission.dispose();
      watched = submission ? { token: crypto.randomUUID(), submission } : undefined;
      submission?.arm();
      const fileName = request.type === "meta-flow-stage" ? request.image.name : request.fileName;
      respond({ ok: true, token: watched?.token, resultOccurrence: nextVideoOccurrence(fileName) });
    },
    (error: unknown) => {
      submission?.dispose();
      respond({ ok: false, message: error instanceof Error ? error.message : "วางช็อตไม่สำเร็จ" });
    },
  ).finally(() => { busy = false; });
  return true;
});
