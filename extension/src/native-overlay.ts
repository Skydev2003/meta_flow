import { chromeHost, connectOverlay, getWorkWindow, loadQueueJob, toggleWorkWindow } from "./background-api";
import { loadEpisode } from "./storage";

let overlay: ReturnType<typeof connectOverlay> | undefined;
let opening: Promise<void> | undefined;
let sourceTabId: number | undefined;

async function snapshot(changeChrome: boolean) {
  const [episode, job] = await Promise.all([loadEpisode(), loadQueueJob()]);
  const currentJob = job?.episodeId === episode?.id ? job : undefined;
  const shots = episode?.shots ?? [];
  const hasUnfinishedShot = shots.some((shot) => shot.status === "generating" || shot.status === "staged");
  const workTabId = currentJob?.status === "running" || currentJob?.status === "pausing" || hasUnfinishedShot
    ? currentJob?.tabId : undefined;
  const preferredTabId = sourceTabId ?? currentJob?.tabId;
  const minimized = changeChrome
    ? await toggleWorkWindow(workTabId, preferredTabId)
    : (await getWorkWindow(workTabId, preferredTabId))?.minimized ?? false;
  const current = shots.find((shot) => shot.id === currentJob?.shotId)
    ?? shots.find((shot) => ["generating", "staged", "pending"].includes(shot.status));
  const ready = shots.filter((shot) => shot.status === "ready" || shot.status === "done").length;
  const waiting = shots.filter((shot) => ["pending", "staged", "generating"].includes(shot.status)).length;
  return {
    type: changeChrome ? "chromeChanged" : "status",
    folder: episode?.folder ?? "ยังไม่มีคิว",
    status: currentJob?.status ?? "idle",
    message: currentJob?.message ?? (current ? "พร้อมเริ่มคิว" : "เปิดแถบข้างเพื่อจัดคิว"),
    shot: current?.title ?? "—",
    scene: current?.scene ?? "",
    index: current ? shots.indexOf(current) + 1 : 0,
    ready,
    waiting,
    shots: shots.map((shot) => shot.status),
    minimized,
  };
}

export async function openNativeOverlay(tabId?: number) {
  if (tabId !== undefined) sourceTabId = tabId;
  if (opening) return opening;
  if (overlay) {
    overlay.postMessage({ type: "show" });
    return;
  }

  const port = connectOverlay();
  overlay = port;
  let changingChrome = false;
  let stateRevision = 0;
  opening = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("หน้าต่างลอยบน Mac ไม่ตอบกลับ กรุณาตรวจตัวเชื่อม Meta Flow"));
      port.disconnect();
    }, 8000);
    port.onDisconnect.addListener(() => {
      clearTimeout(timer);
      if (overlay === port) overlay = undefined;
      const detail = chromeHost?.runtime.lastError?.message;
      reject(new Error(detail ? `เปิดจอ macOS ไม่สำเร็จ (${detail})` : "ตัวเชื่อมหน้าต่างลอยปิดก่อนเปิดจอ"));
    });
    port.onMessage.addListener(({ action }) => {
      if (action === "ready") {
        clearTimeout(timer);
        resolve();
      }
      if (action !== "ready" && action !== "status" && action !== "toggleChrome") return;
      if (changingChrome) return;
      const changeChrome = action === "toggleChrome";
      if (changeChrome) {
        changingChrome = true;
        stateRevision++;
      }
      const revision = stateRevision;
      void (async () => {
        const latest = await snapshot(changeChrome);
        if (overlay === port && revision === stateRevision) port.postMessage(latest);
      })().catch((error: Error) => {
        if (overlay === port && revision === stateRevision) port.postMessage({ type: "error", message: error.message });
      }).finally(() => {
        if (changeChrome) changingChrome = false;
      });
    });
  });
  try {
    await opening;
  } finally {
    opening = undefined;
  }
}
