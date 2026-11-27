export const metaUrl = "https://www.meta.ai/";
export const maxImageBytes = 20 * 1024 * 1024;

export interface StageRequest {
  type: "meta-flow-stage";
  prompt: string;
  image: { name: string; type: string; data: string };
  watch?: boolean;
}

export interface StageReceipt { tabId: number; token: string }
export type StageProgress = "waiting" | "sent" | "lost";
export type MetaRequest = StageRequest
  | { type: "meta-flow-use-attached" | "meta-flow-reconnect"; prompt: string; fileName: string }
  | { type: "meta-flow-progress" | "meta-flow-submit"; token: string }
  | { type: "meta-flow-ready" };
export type StageResult =
  | { ok: true; token?: string; progress?: StageProgress; ready?: boolean }
  | { ok: false; message: string };

interface ExtensionApi {
  tabs: {
    query(filter: { active?: boolean; currentWindow?: boolean; url?: string[] }): Promise<Array<{ id?: number; url?: string; active?: boolean; windowId?: number }>>;
    get(tabId: number): Promise<{ id?: number; url?: string; autoDiscardable?: boolean }>;
    update(tabId: number, options: { active?: boolean; autoDiscardable?: boolean }): Promise<unknown>;
    create(options: { url: string }): Promise<unknown>;
    sendMessage(tabId: number, message: MetaRequest): Promise<StageResult | undefined>;
  };
  runtime: {
    onMessage: {
      addListener(listener: (message: MetaRequest, sender: { id?: string }, respond: (result: StageResult) => void) => boolean | void): void;
    };
    id: string;
  };
}

const host = globalThis as typeof globalThis & { browser?: ExtensionApi; chrome?: ExtensionApi };
export const extensionApi = host.browser ?? host.chrome;

export function isMetaUrl(url?: string) {
  if (!url) return false;
  try {
    return ["https://meta.ai", "https://www.meta.ai"].includes(new URL(url).origin);
  } catch {
    return false;
  }
}
