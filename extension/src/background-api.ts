import { extensionApi, isMetaUrl } from "./protocol";
import type { QueueDebugger } from "./queue-tab";

export const jobKey = "meta-flow-queue-job";
export const jobAlarm = "meta-flow-queue-wake";
export const statusPage = "panel.html?status=1";
const nativeHost = "com.meta_flow.status";
export type StatusAction = "status" | "toggleChrome" | "pauseQueue" | "resumeQueue";

export interface QueueJob {
  id: string;
  episodeId: string;
  tabId: number;
  autoSend: boolean;
  status: "running" | "pausing" | "paused" | "error" | "completed";
  message: string;
  shotId?: string;
  attemptedShotId?: string;
  chatPath?: string;
}

export type QueueCommand =
  | { type: "meta-flow-start-queue"; autoSend: boolean; revision?: string }
  | { type: "meta-flow-pause-queue" }
  | { type: "meta-flow-restart-episode"; revision: string }
  | { type: "meta-flow-open-overlay"; tabId?: number }
  | { type: "meta-flow-status-action"; action: StatusAction };

export interface NativePort {
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: { addListener(listener: (message: { action?: string }) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
}

export interface OverlayStatus {
  folder: string;
  status: string;
  message: string;
  shot: string;
  ready: number;
  shots: string[];
  minimized: boolean;
  canPause: boolean;
  canResume: boolean;
  hasWorkWindow: boolean;
}

interface BackgroundReply { ok: boolean; message?: string; status?: OverlayStatus }

interface ChromeHost {
  debugger?: QueueDebugger;
  runtime: {
    id: string;
    getURL(path: string): string;
    getPlatformInfo(): Promise<{ os: string }>;
    connectNative?(name: string): NativePort;
    lastError?: { message?: string };
    sendMessage(message: QueueCommand): Promise<BackgroundReply | undefined>;
    onMessage: { addListener(listener: (message: QueueCommand, sender: { id?: string; tab?: unknown; url?: string }, respond: (reply: BackgroundReply) => void) => boolean | void): void };
  };
  storage?: {
    session: {
      get(key: string): Promise<Record<string, QueueJob | undefined>>;
      set(values: Record<string, QueueJob>): Promise<void>;
      remove(key: string): Promise<void>;
    };
    onChanged: {
      addListener(listener: (changes: Record<string, { newValue?: QueueJob }>, area: string) => void): void;
      removeListener(listener: (changes: Record<string, { newValue?: QueueJob }>, area: string) => void): void;
    };
  };
  alarms?: {
    create(name: string, info: { periodInMinutes: number }): Promise<void>;
    clear(name: string): Promise<boolean>;
    onAlarm: { addListener(listener: (alarm: { name: string }) => void): void };
  };
  windows?: {
    create(options: { url: string; type: "popup"; width: number; height: number }): Promise<{ id?: number }>;
    get(windowId: number): Promise<{ type?: string; state?: string }>;
    update(windowId: number, options: { focused?: true; state?: "normal" | "minimized" }): Promise<unknown>;
  };
  sidePanel?: { setPanelBehavior(options: { openPanelOnActionClick: boolean }): Promise<void> };
}

export const chromeHost = (globalThis as typeof globalThis & { chrome?: ChromeHost }).chrome;

export async function loadQueueJob() {
  return (await chromeHost?.storage?.session.get(jobKey))?.[jobKey];
}

export async function queueCommand(command: QueueCommand) {
  const reply = await chromeHost?.runtime.sendMessage(command);
  if (!reply?.ok) throw new Error(reply?.message ?? "เชื่อมตัวรันเบื้องหลังไม่ได้ ลองรีโหลด Meta Flow");
  return reply;
}

export function watchQueueJob(callback: () => void) {
  const listener = (changes: Record<string, unknown>, area: string) => {
    if (area === "session" && jobKey in changes) callback();
  };
  chromeHost?.storage?.onChanged.addListener(listener);
  return () => chromeHost?.storage?.onChanged.removeListener(listener);
}

export async function openFloatingPanel() {
  const active = await extensionApi?.tabs.query({ active: true, currentWindow: true });
  await queueCommand({ type: "meta-flow-open-overlay", tabId: active?.find((tab) => isMetaUrl(tab.url))?.id });
}

export function connectOverlay() {
  if (typeof chromeHost?.runtime.connectNative !== "function") {
    throw new Error("Chrome ยังไม่ได้เปิดสิทธิ์ Native Messaging ให้ Meta Flow กรุณาเปิดใช้ส่วนขยายเวอร์ชันล่าสุดที่ chrome://extensions");
  }
  return chromeHost.runtime.connectNative(nativeHost);
}

const checkWindow = async (id: number) => {
  const win = await chromeHost?.windows?.get(id).catch(() => undefined);
  if (win?.type !== "normal") return undefined;
  return { id, state: win.state, minimized: win.state === "minimized" };
};

export async function getWorkWindow(tabId?: number, sourceTabId?: number) {
  const windows = chromeHost?.windows;
  const tabs = extensionApi?.tabs;
  if (!windows || !tabs) return undefined;
  const preferred = tabId ?? sourceTabId;
  if (preferred !== undefined) {
    const tab = await tabs.get(preferred).catch(() => undefined);
    if (tab?.windowId !== undefined && isMetaUrl(tab.url)) {
      const target = await checkWindow(tab.windowId);
      if (target) return target;
    }
    if (tabId !== undefined) return undefined;
  }

  const metaTabs = await tabs.query({ url: ["https://meta.ai/*", "https://www.meta.ai/*"] });
  const ids = new Set<number>();
  for (const tab of metaTabs) {
    if (tab?.windowId !== undefined && isMetaUrl(tab.url)) ids.add(tab.windowId);
  }
  if (ids.size !== 1) return undefined;
  return checkWindow([...ids][0]);
}

export async function toggleWorkWindow(tabId?: number, sourceTabId?: number, beforeMinimize?: () => Promise<void>) {
  const target = await getWorkWindow(tabId, sourceTabId);
  const windows = chromeHost?.windows;
  if (!windows || !target) throw new Error("หา Chrome ที่มีแท็บงานไม่เจอ เปิดแท็บ Meta AI แล้วกดหน้าต่างลอยจากแถบข้างอีกครั้ง");
  const desired = target.minimized ? "normal" : "minimized";
  if (desired === "minimized") await beforeMinimize?.();
  if (target.state === "fullscreen") {
    await windows.update(target.id, { state: "normal" });
    await confirmWindowState(target.id, "normal");
  }
  await windows.update(target.id, { state: desired });
  await confirmWindowState(target.id, desired);
  if (desired === "normal") await windows.update(target.id, { focused: true });
  return desired === "minimized";
}

async function confirmWindowState(id: number, desired: "normal" | "minimized") {
  for (let attempt = 0; attempt < 20; attempt++) {
    const current = await checkWindow(id);
    if (!current) break;
    if (desired === "minimized" ? current.minimized : current.state === "normal" || current.state === "maximized") return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(desired === "minimized" ? "Chrome ยังไม่ได้ย่อหน้าต่างงาน" : "Chrome ยังไม่ได้แสดงหน้าต่างงาน");
}
