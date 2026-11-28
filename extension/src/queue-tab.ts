interface Target { tabId: number }
type DetachListener = (target: { tabId?: number }) => void;

export interface QueueDebugger {
  attach(target: Target, version: string): Promise<void>;
  sendCommand(target: Target, method: "Page.setWebLifecycleState", params: { state: "active" }): Promise<unknown>;
  sendCommand(target: Target, method: "Emulation.setFocusEmulationEnabled", params: { enabled: true }): Promise<unknown>;
  detach(target: Target): Promise<void>;
  onDetach: {
    addListener(listener: DetachListener): void;
    removeListener(listener: DetachListener): void;
  };
}

/** Owns one browser debugging session for the lifetime of the current queue. */
export function keepQueueTabActive(api: QueueDebugger | undefined, tabId: number, verifyTab: () => Promise<unknown>) {
  const target = { tabId };
  let attached = false;
  let disconnected = false;
  let closed = false;
  let opening: Promise<void> | undefined;
  const onDetach: DetachListener = (event) => {
    if (event.tabId === tabId) {
      disconnected = true;
      attached = false;
    }
  };

  const ensure = async () => {
    if (closed) throw new Error("คิวนี้หยุดแล้ว");
    if (disconnected) throw new Error("การทำงานเบื้องหลังถูกตัด กรุณารันคิวต่ออีกครั้ง");
    if (!api) throw new Error("เปิดสิทธิ์ Debugger ให้ Meta Flow ใน chrome://extensions ก่อนรันขณะย่อ Chrome");
    if (!opening && !attached) {
      opening = (async () => {
        await verifyTab();
        await api.attach(target, "1.3");
        attached = true;
        api.onDetach.addListener(onDetach);
        try {
          await verifyTab();
          await api.sendCommand(target, "Page.setWebLifecycleState", { state: "active" });
          await verifyTab();
          await api.sendCommand(target, "Emulation.setFocusEmulationEnabled", { enabled: true });
        } catch (error) {
          api.onDetach.removeListener(onDetach);
          if (attached) await api.detach(target).catch(() => {});
          attached = false;
          throw error;
        }
      })().finally(() => { opening = undefined; });
    }
    await opening;
    if (closed) throw new Error("คิวนี้หยุดแล้ว");
    if (disconnected) throw new Error("การทำงานเบื้องหลังถูกตัด กรุณารันคิวต่ออีกครั้ง");
  };

  return {
    ensure,
    get connected() { return attached && !opening && !closed && !disconnected; },
    async close() {
      closed = true;
      await opening?.catch(() => {});
      api?.onDetach.removeListener(onDetach);
      if (attached) await api?.detach(target).catch(() => {});
      attached = false;
    },
  };
}
