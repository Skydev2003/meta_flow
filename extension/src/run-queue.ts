import type { Episode, Shot } from "./episode";
import type { StageProgress, StageReceipt } from "./protocol";

interface QueueRun {
  tabId?: number;
  current: () => Episode | undefined;
  prepare: (shot: Shot, tabId?: number) => Promise<StageReceipt>;
  progress: (receipt: StageReceipt) => Promise<StageProgress>;
  submit?: (receipt: StageReceipt) => Promise<StageProgress>;
  reconnect?: (shot: Shot, tabId?: number) => Promise<StageReceipt>;
  markSent: (shotId: string) => Promise<void>;
  result?: (shot: Shot, tabId?: number) => Promise<"waiting" | "ready">;
  markReady?: (shotId: string) => Promise<void>;
  isPaused: () => boolean;
  wait: () => Promise<void>;
}

export async function runQueue(queue: QueueRun) {
  let tabId = queue.tabId;
  while (!queue.isPaused()) {
    const shots = queue.current()?.shots ?? [];
    const generating = shots.find((shot) => shot.status === "generating");
    if (generating) {
      if (!queue.result || !queue.markReady) throw new Error("คลิปก่อนหน้ายังรอผล กรุณาเปิดคิวใน Chrome เพื่อรอต่อ");
      const deadline = Date.now() + 20 * 60_000;
      while (!queue.isPaused()) {
        if (Date.now() >= deadline) throw new Error("รอผลวิดีโอเกิน 20 นาที คิวหยุดไว้ที่ช็อตเดิม");
        const result = await queue.result(generating, tabId);
        if (queue.isPaused()) return;
        if (result === "ready") {
          await queue.markReady(generating.id);
          break;
        }
        await queue.wait();
      }
      continue;
    }
    const staged = shots.find((shot) => shot.status === "staged");
    const shot = staged ?? shots.find((shot) => shot.status === "pending");
    if (!shot) return;

    let receipt = staged ? staged.receipt : await queue.prepare(shot, tabId);
    let mayReconnect = Boolean(staged && queue.reconnect);
    if (!receipt && mayReconnect && queue.reconnect && !queue.isPaused()) {
      mayReconnect = false;
      receipt = await queue.reconnect(shot, tabId);
    }
    if (!receipt) throw new Error("มีช็อตค้างอยู่ใน Meta AI ตรวจช่องกรอก แล้วบันทึกสถานะหรือส่งช็อตกลับเข้าคิวก่อน");
    if (tabId !== undefined && receipt.tabId !== tabId) throw new Error("ช็อตนี้อยู่ในแท็บ Meta AI อีกแท็บ");
    tabId = receipt.tabId;
    const autoDeadline = Date.now() + 120_000;
    while (!queue.isPaused()) {
      if (queue.submit && Date.now() >= autoDeadline) {
        throw new Error("Meta AI ยังไม่ยืนยันการส่งช็อตนี้ กรุณาตรวจช่องแชตก่อนรันต่อ");
      }
      const progress = await (queue.submit ?? queue.progress)(receipt);
      if (queue.isPaused()) return;
      if (progress === "lost" && mayReconnect && queue.reconnect) {
        mayReconnect = false;
        receipt = await queue.reconnect(shot, tabId);
        continue;
      }
      if (progress === "lost") throw new Error("ติดตามการส่งช็อตนี้ไม่ได้ กรุณาตรวจ Meta AI แล้วบันทึกว่าส่งแล้ว หรือส่งช็อตกลับเข้าคิว");
      if (progress === "sent") {
        await queue.markSent(shot.id);
        break;
      }
      await queue.wait();
    }
  }
}
