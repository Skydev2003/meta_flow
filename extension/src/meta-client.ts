import { chromeHost } from "./background-api";
import { extensionApi, isMetaUrl, maxImageBytes, metaUrl, type MetaRequest, type StageReceipt } from "./protocol";

export async function openMeta() {
  if (!extensionApi?.tabs) {
    window.open(metaUrl, "_blank", "noopener,noreferrer");
    return;
  }
  const local = await extensionApi.tabs.query({ currentWindow: true, url: metaUrls });
  const existing = local[0] ?? (await extensionApi.tabs.query({ url: metaUrls }))[0];
  if (existing?.id !== undefined) {
    await extensionApi.tabs.update(existing.id, { active: true });
    if (existing.windowId !== undefined) await chromeHost?.windows?.update(existing.windowId, { focused: true, state: "normal" });
  } else await extensionApi.tabs.create({ url: metaUrl });
}

async function dataUrl(file: File, mime: string) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const parts: string[] = [];
  const chunkSize = 0x6000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))));
  }
  return `data:${mime};base64,${parts.join("")}`;
}

const metaUrls = ["https://www.meta.ai/*", "https://meta.ai/*"];

export async function pickMetaTab() {
  const tabs = extensionApi?.tabs;
  const active = (await tabs?.query({ active: true, currentWindow: true }))?.find((tab) => isMetaUrl(tab.url));
  if (active?.id !== undefined) return active.id;
  const matching = (await tabs?.query({ url: metaUrls }))?.filter((tab) => tab.id !== undefined && isMetaUrl(tab.url)) ?? [];
  if (matching.length === 1) return matching[0].id!;
  throw new Error(matching.length ? "เลือกแท็บ Meta AI ที่ต้องการ แล้วเริ่มคิวจากแถบข้างของแท็บนั้น" : "เปิดแท็บ Meta AI ก่อนเริ่มคิว");
}

async function sendStage(message: MetaRequest, tabId?: number): Promise<StageReceipt> {
  if (!extensionApi?.tabs) throw new Error("เปิดแถบข้างจากส่วนขยายเพื่อวางช็อตบน Meta AI");
  const tab = tabId !== undefined ? await extensionApi.tabs.get(tabId)
    : (await extensionApi.tabs.query({ active: true, currentWindow: true }))[0];
  if (tab?.id === undefined || !isMetaUrl(tab.url)) {
    throw new Error("เปิดแท็บ Meta AI ในหน้าต่างนี้ แล้วกดวางช็อตอีกครั้ง");
  }
  const response = await extensionApi.tabs.sendMessage(tab.id, message).catch(() => {
    throw new Error("เชื่อมหน้า Meta AI ไม่สำเร็จ ลองรีเฟรชแท็บ Meta AI แล้วกลับมากดวางช็อต");
  });
  if (!response?.ok) throw new Error(response?.message ?? "หน้า Meta AI ไม่ตอบกลับ");
  if (!response.token) throw new Error("ตัวเชื่อม Meta AI ยังไม่อัปเดต กรุณารีเฟรชแท็บ Meta AI");
  return { tabId: tab.id, token: response.token, resultOccurrence: response.resultOccurrence };
}

export async function stageOnMeta(file: File, prompt: string, tabId?: number) {
  if (file.size > maxImageBytes) throw new Error("ภาพใหญ่กว่า 20 MB กรุณาแนบไฟล์บน Meta AI ด้วยตนเอง");
  const inferredType = /\.webp$/i.test(file.name) ? "image/webp" : /\.png$/i.test(file.name) ? "image/png" : "image/jpeg";
  return sendStage({
    type: "meta-flow-stage",
    prompt,
    watch: true,
    image: { name: file.name, type: inferredType, data: await dataUrl(file, inferredType) },
  }, tabId);
}

export const stageAttachedOnMeta = (prompt: string, fileName: string) => sendStage({ type: "meta-flow-use-attached", prompt, fileName });
export const reconnectStagedOnMeta = (prompt: string, fileName: string, tabId?: number) =>
  sendStage({ type: "meta-flow-reconnect", prompt, fileName }, tabId);

export async function getStageProgress(receipt: StageReceipt) {
  const response = await extensionApi?.tabs.sendMessage(receipt.tabId, { type: "meta-flow-progress", token: receipt.token }).catch(() => undefined);
  return response?.ok ? response.progress ?? "lost" : "lost";
}

export async function canPrepareOnMeta(tabId: number) {
  const tab = await extensionApi?.tabs.get(tabId);
  if (!isMetaUrl(tab?.url)) throw new Error("แท็บที่รันคิวไม่ได้เปิด Meta AI");
  const response = await extensionApi?.tabs.sendMessage(tabId, { type: "meta-flow-ready" }).catch(() => undefined);
  if (!response?.ok || typeof response.ready !== "boolean") throw new Error("ตัวเชื่อม Meta AI ไม่พร้อม กรุณารีเฟรชแท็บ Meta AI แล้วรันต่อ");
  return response.ready;
}

export async function getVideoResult(tabId: number, fileName: string, occurrence: number) {
  const response = await extensionApi?.tabs.sendMessage(tabId, { type: "meta-flow-video", fileName, occurrence }).catch(() => undefined);
  if (!response?.ok || typeof response.ready !== "boolean") {
    throw new Error("ตรวจผลวิดีโอจากแท็บเดิมไม่ได้ คิวหยุดที่ช็อตนี้");
  }
  return response;
}

export async function submitStagedOnMeta(receipt: StageReceipt, background = false) {
  if (!extensionApi?.tabs) return "lost";
  const tab = background ? await extensionApi.tabs.get(receipt.tabId)
    : (await extensionApi.tabs.query({ active: true, currentWindow: true }))[0];
  if (tab?.id !== receipt.tabId || !isMetaUrl(tab.url)) {
    throw new Error("สลับกลับไปยังแท็บ Meta AI ที่เริ่มรันคิว แล้วกดรันต่อ");
  }
  const response = await extensionApi.tabs.sendMessage(receipt.tabId, { type: "meta-flow-submit", token: receipt.token }).catch(() => undefined);
  if (response && !response.ok) throw new Error(response.message);
  return response?.progress ?? "lost";
}
