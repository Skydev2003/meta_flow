import { useEffect, useRef, useState } from "react";
import { queueCommand, type OverlayStatus, type StatusAction } from "./background-api";
import { Icon } from "./icons";
import "./panel.css";

const labels: Record<string, string> = {
  idle: "พร้อมดูคิว",
  running: "กำลังรัน",
  pausing: "กำลังพัก",
  paused: "พักคิว",
  error: "ต้องตรวจสอบ",
  completed: "คิวเสร็จแล้ว",
};

export function BrowserStatus() {
  const [snapshot, setSnapshot] = useState<OverlayStatus>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const actionInFlight = useRef(false);
  const revision = useRef(0);

  async function send(action: StatusAction) {
    if (actionInFlight.current) return;
    const isAction = action !== "status";
    const request = ++revision.current;
    if (isAction) {
      actionInFlight.current = true;
      setBusy(true);
      setError("");
    }
    try {
      const reply = await queueCommand({ type: "meta-flow-status-action", action });
      if (reply.status && request === revision.current) setSnapshot(reply.status);
    } catch (failure) {
      if (request === revision.current) setError(failure instanceof Error ? failure.message : "เชื่อมคิว Meta Flow ไม่สำเร็จ");
    } finally {
      if (isAction) {
        actionInFlight.current = false;
        setBusy(false);
      }
    }
  }

  useEffect(() => {
    const initial = setTimeout(() => void send("status"), 0);
    const timer = setInterval(() => void send("status"), 1600);
    return () => {
      clearTimeout(initial);
      clearInterval(timer);
    };
  }, []);

  const status = snapshot?.status ?? "";
  const total = snapshot?.shots.length ?? 0;
  return (
    <main className="meta-flow browser-status">
      <section className="run-desk" aria-label="สถานะคิว Meta Flow">
        <div className="run-summary">
          <Icon name="film" size={19} />
          <h1>Meta Flow</h1>
          <strong>{labels[status] ?? "กำลังเชื่อมต่อ"}</strong>
        </div>
        <p className="run-hint">{snapshot?.folder ?? "หน้าต่างสถานะ"}</p>
        <p className="browser-count"><strong>{snapshot?.ready ?? 0} / {total}</strong> คลิปพร้อม</p>
        <progress aria-label="ความคืบหน้าคิว" value={snapshot?.ready ?? 0} max={Math.max(1, total)} />
        {snapshot && snapshot.shot !== "—" && <p>{snapshot.shot}</p>}
        <p className="browser-status-message" role="status">{error || snapshot?.message}</p>
        <div className="run-controls">
          {(snapshot?.canPause || snapshot?.canResume) && (
            <button className="primary" disabled={busy} onClick={() => void send(snapshot.canPause ? "pauseQueue" : "resumeQueue")}>
              {snapshot.canPause ? "พักคิว" : "ทำต่ออัตโนมัติ"}
            </button>
          )}
          <button className="secondary" disabled={busy || !snapshot?.hasWorkWindow} onClick={() => void send("toggleChrome")}>
            {snapshot?.minimized ? "แสดงเบราว์เซอร์" : "ย่อเบราว์เซอร์"}
          </button>
        </div>
      </section>
    </main>
  );
}
