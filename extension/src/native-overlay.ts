import { chromeHost, connectOverlay, getWorkWindow, loadQueueJob, statusPage, toggleWorkWindow, type StatusAction } from "./background-api";
import { loadEpisode } from "./storage";
import { hasRunnableShots } from "./episode";

let overlay: ReturnType<typeof connectOverlay> | undefined;
let opening: Promise<void> | undefined;
let sourceTabId: number | undefined;
let popupId: number | undefined;

export interface QueueControl {
  enable(jobId: string): Promise<void>;
  connected(tabId: number): boolean;
  pause(jobId: string): Promise<void>;
  resume(episodeId: string, revision: string): Promise<void>;
}

type OverlayAction = StatusAction | "ready" | "enableControl";

export async function overlaySnapshot(action: OverlayAction, control: QueueControl) {
  const [episode, job] = await Promise.all([loadEpisode(), loadQueueJob()]);
  let currentJob = job?.episodeId === episode?.id ? job : undefined;
  const canResume = () => Boolean(episode && hasRunnableShots(episode.shots) && (
    (currentJob?.autoSend && ["paused", "error"].includes(currentJob.status))
    || (!currentJob && episode.shots.some((shot) => shot.resultPath) && !episode.shots.some((shot) => shot.status === "staged"))
  ));
  if (action === "resumeQueue") {
    if (!episode || !canResume()) throw new Error("เริ่มคิวจากแถบข้างของ Meta Flow ก่อน");
    await control.resume(episode.id, episode.revision);
    currentJob = await loadQueueJob();
  } else if (action === "pauseQueue" && currentJob?.status === "running") {
    await control.pause(currentJob.id);
    currentJob = await loadQueueJob();
  }
  const shots = episode?.shots ?? [];
  const hasUnfinishedShot = shots.some((shot) => shot.status === "generating" || shot.status === "staged");
  const workTabId = currentJob?.status === "running" || currentJob?.status === "pausing" || hasUnfinishedShot
    ? currentJob?.tabId : undefined;
  const preferredTabId = sourceTabId ?? currentJob?.tabId;
  const runnable = currentJob?.status === "running" && currentJob.autoSend ? currentJob : undefined;
  const enableControl = runnable ? () => control.enable(runnable.id) : undefined;
  if (action === "enableControl") {
    if (!enableControl) throw new Error("เริ่มคิวอัตโนมัติจากแถบข้างก่อนคุมแท็บงาน");
    await enableControl();
  }
  const workWindow = await getWorkWindow(workTabId, preferredTabId);
  const minimized = action === "toggleChrome"
    ? await toggleWorkWindow(workTabId, preferredTabId, enableControl)
    : workWindow?.minimized ?? false;
  const current = shots.find((shot) => shot.id === currentJob?.shotId)
    ?? shots.find((shot) => ["generating", "staged", "pending"].includes(shot.status));
  const ready = shots.filter((shot) => shot.status === "ready" || shot.status === "done").length;
  const waiting = shots.filter((shot) => ["pending", "staged", "generating"].includes(shot.status)).length;
  return {
    type: action === "toggleChrome" ? "chromeChanged" : action === "ready" || action === "status" ? "status" : "controlChanged",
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
    controlling: currentJob ? control.connected(currentJob.tabId) : false,
    canControl: Boolean(enableControl),
    canPause: currentJob?.status === "running",
    canResume: canResume(),
    hasWorkWindow: Boolean(workWindow),
  };
}

export async function openOverlay(tabId: number | undefined, control: QueueControl) {
  if (tabId !== undefined) sourceTabId = tabId;
  if (!chromeHost) throw new Error("เปิดหน้าต่างสถานะจากส่วนขยาย Meta Flow");
  if ((await chromeHost.runtime.getPlatformInfo()).os === "mac") {
    try {
      await openNativeOverlay(control);
      return;
    } catch {
      // The downloadable extension can still show status before installing the Mac helper.
    }
  }
  const { windows, runtime } = chromeHost;
  if (!windows) throw new Error("เบราว์เซอร์นี้เปิดหน้าต่างสถานะไม่ได้");
  if (popupId !== undefined && await windows.get(popupId).catch(() => undefined)) {
    await windows.update(popupId, { focused: true });
  } else {
    popupId = (await windows.create({ url: runtime.getURL(statusPage), type: "popup", width: 410, height: 330 })).id;
  }
}

async function openNativeOverlay(control: QueueControl) {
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
      if (action !== "ready" && action !== "status" && action !== "toggleChrome" && action !== "enableControl" && action !== "pauseQueue" && action !== "resumeQueue") return;
      if (changingChrome) return;
      const changeChrome = action !== "ready" && action !== "status";
      if (changeChrome) {
        changingChrome = true;
        stateRevision++;
      }
      const revision = stateRevision;
      void (async () => {
        const latest = await overlaySnapshot(action, control);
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
