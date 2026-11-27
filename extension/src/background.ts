import { chromeHost as host, jobAlarm, jobKey, loadQueueJob, type QueueJob } from "./background-api";
import type { Episode, Shot } from "./episode";
import { canPrepareOnMeta, getStageProgress, pickMetaTab, reconnectStagedOnMeta, stageOnMeta, submitStagedOnMeta } from "./meta-client";
import { extensionApi } from "./protocol";
import { runQueue } from "./run-queue";
import { loadEpisode, loadImage, saveEpisode } from "./storage";

const messageOf = (error: unknown) => error instanceof Error ? error.message : "ตัวรันคิวทำงานไม่สำเร็จ";
const storage = host?.storage?.session;
const alarms = host?.alarms;
let active: QueueJob | undefined;

async function saveJob(job: QueueJob) {
  await storage?.set({ [jobKey]: job });
}

function updateShot(episodeId: string, shotId: string, changes: Partial<Shot>) {
  return navigator.locks.request("meta-flow-queue", async () => {
    const episode = await loadEpisode();
    if (episode?.id !== episodeId || !episode.shots.some((shot) => shot.id === shotId)) {
      throw new Error("คิวถูกเปลี่ยนระหว่างรัน กรุณาตรวจโครงการก่อนเริ่มใหม่");
    }
    const next = {
      ...episode,
      revision: crypto.randomUUID(),
      shots: episode.shots.map((shot) => shot.id === shotId ? { ...shot, ...changes } : shot),
    };
    await saveEpisode(next);
    return next;
  });
}

async function execute(job: QueueJob) {
  let previousDiscardable: boolean | undefined;
  try {
    let episode: Episode | undefined = await loadEpisode();
    if (episode?.id !== job.episodeId) throw new Error("โครงการนี้ถูกเปลี่ยน กรุณาเริ่มคิวอีกครั้ง");
    const tab = await extensionApi?.tabs.get(job.tabId);
    previousDiscardable = tab?.autoDiscardable;
    if (previousDiscardable) await extensionApi?.tabs.update(job.tabId, { autoDiscardable: false });

    async function publish(message: string, shotId?: string) {
      job.message = message;
      if (shotId) job.shotId = shotId;
      await saveJob(job);
    }

    await runQueue({
      tabId: job.tabId,
      current: () => episode,
      isPaused: () => job.status !== "running",
      prepare: async (shot) => {
        if (job.autoSend && !await canPrepareOnMeta(job.tabId)) {
          await publish(`รอ Meta AI พร้อมก่อนวาง ${shot.name}`, shot.id);
          const deadline = Date.now() + 600_000;
          do {
            if (job.status !== "running") throw new Error("พักคิวแล้ว");
            if (Date.now() >= deadline) throw new Error("Meta AI ใช้เวลาตอบเกิน 10 นาที ตรวจผลก่อนรันต่อ");
            await new Promise((resolve) => setTimeout(resolve, 1250));
          } while (!await canPrepareOnMeta(job.tabId));
        }
        if (job.status !== "running") throw new Error("พักคิวแล้ว");
        const image = await loadImage(shot.id);
        if (!image) throw new Error(`ไม่พบ ${shot.name} ในเครื่อง กรุณานำเข้าโฟลเดอร์อีกครั้ง`);
        await publish(`กำลังวาง ${shot.name}`, shot.id);
        const receipt = await stageOnMeta(image, shot.prompt, job.tabId);
        episode = await updateShot(job.episodeId, shot.id, { status: "staged", receipt });
        await publish(`${shot.name} · ${job.autoSend ? "กำลังส่ง" : "รอให้กด Send ใน Meta AI"}`, shot.id);
        return receipt;
      },
      progress: getStageProgress,
      submit: job.autoSend ? async (receipt) => {
        if (job.status !== "running") return "waiting";
        const staged = episode?.shots.find((shot) => shot.receipt?.token === receipt.token && shot.status === "staged");
        if (!staged) return "lost";
        if (job.attemptedShotId !== staged.id) {
          const progress = await getStageProgress(receipt);
          if (progress !== "waiting") return progress;
          job.attemptedShotId = staged.id;
          await saveJob(job);
        }
        if (job.status !== "running") return "waiting";
        return submitStagedOnMeta(receipt, true);
      } : undefined,
      reconnect: async (shot) => {
        if (job.attemptedShotId === shot.id) throw new Error("คิวยืนยันการส่งครั้งก่อนแล้วไม่ได้ กรุณาตรวจใน Meta AI ก่อนส่งช็อตนี้อีกครั้ง");
        const receipt = await reconnectStagedOnMeta(shot.prompt, shot.name, job.tabId);
        episode = await updateShot(job.episodeId, shot.id, { receipt });
        await publish(`${shot.name} · เชื่อมร่างเดิมแล้ว`, shot.id);
        return receipt;
      },
      markSent: async (shotId) => {
        episode = await updateShot(job.episodeId, shotId, { status: "sent", receipt: undefined });
        job.attemptedShotId = undefined;
        await publish("ส่งช็อตแล้ว", shotId);
      },
      wait: () => new Promise((resolve) => setTimeout(resolve, 750)),
    });
    job.status = job.status === "pausing" ? "paused" : "completed";
    job.message = job.status === "paused" ? "พักคิวแล้ว" : "ส่งคิวครบแล้ว เปิดช็อตเพื่อตรวจผลได้";
  } catch (error) {
    job.status = job.status === "pausing" ? "paused" : "error";
    job.message = job.status === "paused" ? "พักคิวแล้ว" : messageOf(error);
  } finally {
    try {
      if (previousDiscardable) await extensionApi?.tabs.update(job.tabId, { autoDiscardable: true }).catch(() => {});
      await saveJob(job);
      await alarms?.clear(jobAlarm);
    } finally {
      active = undefined;
    }
  }
}

function launch(job: QueueJob) {
  if (active || job.status !== "running") return;
  active = job;
  void execute(job).catch(console.error);
}

async function resume() {
  const job = await loadQueueJob();
  if (job?.status === "running") launch(job);
  else if (!active) await alarms?.clear(jobAlarm);
}

alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === jobAlarm) void resume().catch(console.error);
});

const runtime = host?.runtime;
runtime?.onMessage.addListener((command, sender, respond) => {
  if (sender.id !== runtime?.id || (command.type !== "meta-flow-start-queue" && command.type !== "meta-flow-pause-queue")) return;
  void navigator.locks.request("meta-flow-background-control", async () => {
    if (command.type === "meta-flow-pause-queue") {
      const job = active ?? await loadQueueJob();
      if (job?.status === "running") {
        job.status = active ? "pausing" : "paused";
        job.message = active ? "กำลังพักคิว" : "พักคิวแล้ว";
        await saveJob(job);
        if (!active) await alarms?.clear(jobAlarm);
      }
    } else {
      const previous = await loadQueueJob();
      if (active || previous?.status === "running") throw new Error("มีคิวกำลังรันอยู่");
      const episode = await loadEpisode();
      if (!episode?.shots.some((shot) => shot.status === "pending" || shot.status === "staged")) throw new Error("ไม่มีช็อตที่รอรัน");
      const staged = episode.shots.find((shot) => shot.status === "staged");
      const job: QueueJob = {
        id: crypto.randomUUID(),
        episodeId: episode.id,
        tabId: staged?.receipt?.tabId ?? await pickMetaTab(),
        autoSend: command.autoSend,
        status: "running",
        message: "กำลังเตรียมคิว",
        attemptedShotId: previous?.episodeId === episode.id && staged?.id === previous.attemptedShotId ? previous.attemptedShotId : undefined,
      };
      await alarms?.create(jobAlarm, { periodInMinutes: 0.5 });
      await saveJob(job);
      launch(job);
    }
  }).then(() => respond({ ok: true }), (error) => respond({ ok: false, message: messageOf(error) }));
  return true;
});

void host?.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);
