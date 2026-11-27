export const jobKey = "meta-flow-queue-job";
export const jobAlarm = "meta-flow-queue-wake";
export const floatingPage = "panel.html?window=1";

export interface QueueJob {
  id: string;
  episodeId: string;
  tabId: number;
  autoSend: boolean;
  status: "running" | "pausing" | "paused" | "error" | "completed";
  message: string;
  shotId?: string;
  attemptedShotId?: string;
}

export type QueueCommand =
  | { type: "meta-flow-start-queue"; autoSend: boolean }
  | { type: "meta-flow-pause-queue" };

interface BackgroundReply { ok: boolean; message?: string }

interface ChromeHost {
  runtime: {
    id: string;
    getURL(path: string): string;
    sendMessage(message: QueueCommand): Promise<BackgroundReply | undefined>;
    onMessage: { addListener(listener: (message: QueueCommand, sender: { id?: string; tab?: unknown }, respond: (reply: BackgroundReply) => void) => boolean | void): void };
  };
  storage?: {
    session: {
      get(key: string): Promise<Record<string, QueueJob | undefined>>;
      set(values: Record<string, QueueJob>): Promise<void>;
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
    create(options: { url: string; type: "popup"; width: number; height: number }): Promise<unknown>;
    getAll(options: { populate: true; windowTypes: "popup"[] }): Promise<Array<{ id?: number; tabs?: Array<{ url?: string }> }>>;
    update(windowId: number, options: { focused: boolean; state: "normal" }): Promise<unknown>;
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
}

export function watchQueueJob(callback: () => void) {
  const listener = (changes: Record<string, unknown>, area: string) => {
    if (area === "session" && jobKey in changes) callback();
  };
  chromeHost?.storage?.onChanged.addListener(listener);
  return () => chromeHost?.storage?.onChanged.removeListener(listener);
}

export async function openFloatingPanel() {
  const host = chromeHost;
  if (!host?.windows) throw new Error("หน้าต่างลอยใช้งานได้ใน Chrome");
  const url = host.runtime.getURL(floatingPage);
  const windows = await host.windows.getAll({ populate: true, windowTypes: ["popup"] });
  const existing = windows.find((item) => item.tabs?.some((tab) => tab.url === url));
  if (existing?.id !== undefined) {
    await host.windows.update(existing.id, { focused: true, state: "normal" });
    return;
  }
  await host.windows.create({ url, type: "popup", width: 760, height: 810 });
}
