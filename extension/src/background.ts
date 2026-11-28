import { chromeHost as host, jobAlarm, jobKey, loadQueueJob, statusPage, type QueueJob } from "./background-api";
import { hasRunnableShots, restartEpisode, type Episode, type Shot } from "./episode";
import { canPrepareOnMeta, getStageProgress, getVideoResult, pickMetaTab, reconnectStagedOnMeta, stageOnMeta, submitStagedOnMeta } from "./meta-client";
import { extensionApi, findOpenQueueChat, isMetaHome, isMetaUrl, metaChatPath } from "./protocol";
import { runQueue } from "./run-queue";
import { openOverlay, overlaySnapshot, type QueueControl } from "./native-overlay";
import { keepQueueTabActive } from "./queue-tab";
import { loadEpisode, loadImage, saveEpisode } from "./storage";

const messageOf = (error: unknown) => error instanceof Error ? error.message : "ตัวรันคิวทำงานไม่สำเร็จ";
const storage = host?.storage?.session;
const alarms = host?.alarms;
let active: QueueJob | undefined;
let tabControl: { tabId: number; session: ReturnType<typeof keepQueueTabActive> } | undefined;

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
  const verifyChat = async () => {
    const tab = await extensionApi?.tabs.get(job.tabId);
    if (!tab || !isMetaUrl(tab.url) || (job.chatPath && metaChatPath(tab.url) !== job.chatPath)) {
      throw new Error("คิวนี้ผูกกับแชตเดิม กรุณากลับไปที่แชตนั้นในแท็บเดิมแล้วรันต่อ");
    }
    return tab;
  };
  const tabSession = keepQueueTabActive(host?.debugger, job.tabId, verifyChat);
  tabControl = { tabId: job.tabId, session: tabSession };
  try {
    const loaded = await loadEpisode();
    if (loaded?.id !== job.episodeId) throw new Error("โครงการนี้ถูกเปลี่ยน กรุณาเริ่มคิวอีกครั้ง");
    let episode: Episode = loaded;
    async function checkChat() {
      const tab = await verifyChat();
      if (job.autoSend && job.status === "running" && tab.windowId !== undefined
        && (await host?.windows?.get(tab.windowId))?.state === "minimized") {
        await tabSession.ensure();
      }
      return tab;
    }
    const tab = await checkChat();
    previousDiscardable = tab?.autoDiscardable;
    if (previousDiscardable) await extensionApi?.tabs.update(job.tabId, { autoDiscardable: false });

    async function publish(message: string, shotId?: string) {
      job.message = message;
      if (shotId) job.shotId = shotId;
      await saveJob(job);
    }

    const lastExisting = episode.shots.findLast((shot) => ["sent", "generating", "ready", "done"].includes(shot.status));
    if (lastExisting?.status === "sent" && !episode.shots.some((shot) => shot.status === "generating")) {
      episode = await updateShot(job.episodeId, lastExisting.id, {
        status: "generating", resultTabId: job.tabId, resultPath: job.chatPath, resultOccurrence: 0,
      });
      await publish(`ตรวจวิดีโอของ ${lastExisting.name} ที่ส่งไว้ก่อนอัปเดต`, lastExisting.id);
    }

    await runQueue({
      tabId: job.tabId,
      current: () => episode,
      isPaused: () => job.status !== "running",
      prepare: async (shot) => {
        await checkChat();
        if (job.autoSend && !await canPrepareOnMeta(job.tabId)) {
          await publish(`รอ Meta AI พร้อมก่อนวาง ${shot.name}`, shot.id);
          const deadline = Date.now() + 600_000;
          do {
            if (job.status !== "running") throw new Error("พักคิวแล้ว");
            if (Date.now() >= deadline) throw new Error("Meta AI ใช้เวลาตอบเกิน 10 นาที ตรวจผลก่อนรันต่อ");
            await new Promise((resolve) => setTimeout(resolve, 1250));
            await checkChat();
          } while (!await canPrepareOnMeta(job.tabId));
        }
        if (job.status !== "running") throw new Error("พักคิวแล้ว");
        await checkChat();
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
        await checkChat();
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
        await checkChat();
        if (job.attemptedShotId === shot.id) throw new Error("คิวยืนยันการส่งครั้งก่อนแล้วไม่ได้ กรุณาตรวจใน Meta AI ก่อนส่งช็อตนี้อีกครั้ง");
        const receipt = await reconnectStagedOnMeta(shot.prompt, shot.name, job.tabId);
        episode = await updateShot(job.episodeId, shot.id, { receipt });
        await publish(`${shot.name} · เชื่อมร่างเดิมแล้ว`, shot.id);
        return receipt;
      },
      markSent: async (shotId) => {
        const shot = episode.shots.find((item) => item.id === shotId);
        episode = await updateShot(job.episodeId, shotId, {
          status: "generating", receipt: undefined, resultTabId: job.tabId,
          resultPath: job.chatPath, resultOccurrence: shot?.receipt?.resultOccurrence ?? 0,
        });
        job.attemptedShotId = undefined;
        await publish(`รอวิดีโอของ ${shot?.name ?? "ช็อตนี้"}`, shotId);
      },
      result: async (shot) => {
        if (job.shotId !== shot.id || !job.message.startsWith("รอวิดีโอ")) {
          await publish(`รอวิดีโอของ ${shot.name}`, shot.id);
        }
        if (shot.resultTabId !== undefined && job.tabId !== shot.resultTabId) throw new Error("วิดีโอช็อตนี้อยู่ในแท็บอื่น คิวหยุดรอที่ช็อตเดิม");
        await checkChat();
        const result = await getVideoResult(job.tabId, shot.name, shot.resultOccurrence ?? 0);
        if (result.matched && result.chatPath) {
          if (job.chatPath && result.chatPath !== job.chatPath) throw new Error("แชต Meta AI เปลี่ยนไป คิวหยุดไว้ที่ช็อตเดิม");
          if (!job.chatPath) {
            job.chatPath = result.chatPath;
            episode = await updateShot(job.episodeId, shot.id, { resultPath: job.chatPath });
            await saveJob(job);
          }
        }
        return result.ready && result.matched && result.chatPath === job.chatPath ? "ready" : "waiting";
      },
      markReady: async (shotId) => {
        episode = await updateShot(job.episodeId, shotId, { status: "ready", resultPath: job.chatPath });
        await publish("ยืนยันผลวิดีโอแล้ว", shotId);
      },
      wait: () => new Promise((resolve) => setTimeout(resolve, 750)),
    });
    job.status = job.status === "pausing" ? "paused" : "completed";
    job.message = job.status === "paused" ? "พักคิวแล้ว" : "ยืนยันผลวิดีโอครบตามคิวที่รันแล้ว";
  } catch (error) {
    job.status = job.status === "pausing" ? "paused" : "error";
    job.message = job.status === "paused" ? "พักคิวแล้ว" : messageOf(error);
  } finally {
    try {
      await tabSession.close();
      tabControl = undefined;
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
async function pauseQueue(expectedId?: string) {
  const job = active ?? await loadQueueJob();
  if (job?.status !== "running" || (expectedId !== undefined && job.id !== expectedId)) return;
  job.status = active ? "pausing" : "paused";
  job.message = active ? "กำลังพักคิว" : "พักคิวแล้ว";
  await saveJob(job);
  if (!active) await alarms?.clear(jobAlarm);
}

async function startQueue(autoSend: boolean, revision?: string, episodeId?: string) {
  const previous = await loadQueueJob();
  if (active || previous?.status === "running") throw new Error("มีคิวกำลังรันอยู่");
  const episode = await loadEpisode();
  if (!episode || (episodeId !== undefined && episodeId !== episode.id) || !hasRunnableShots(episode.shots)) throw new Error("ไม่มีช็อตที่รอรัน");
  if (revision && episode.revision !== revision) throw new Error("คิวเพิ่งถูกอัปเดต กรุณาตรวจช็อตแล้วลองอีกครั้ง");
  const staged = episode.shots.find((shot) => shot.status === "staged");
  if (autoSend && staged && previous?.episodeId !== episode.id
    && (!staged.receipt || await getStageProgress(staged.receipt) !== "waiting")) {
    throw new Error("มีช็อตรอส่งก่อน Chrome ปิด กรุณาตรวจแชตเดิมหรือใช้โหมดตรวจทีละช็อตเพื่อป้องกันการส่งซ้ำ");
  }
  const generating = episode.shots.find((shot) => shot.status === "generating");
  const previousPath = previous?.episodeId === episode.id ? previous.chatPath : undefined;
  const savedResult = episode.shots.findLast((shot) => shot.resultPath && ["ready", "done"].includes(shot.status));
  const previousTab = previous?.episodeId === episode.id ? previous.tabId : undefined;
  const chatPath = generating?.resultPath ?? previousPath ?? savedResult?.resultPath;
  const originalId = generating?.resultTabId ?? staged?.receipt?.tabId ?? previousTab ?? savedResult?.resultTabId;
  const original = originalId === undefined ? undefined : await extensionApi?.tabs.get(originalId).catch(() => undefined);
  let tabId = originalId ?? await pickMetaTab();
  let tab = originalId === undefined ? await extensionApi?.tabs.get(tabId) : original;
  if (!isMetaUrl(tab?.url) || (chatPath && metaChatPath(tab?.url) !== chatPath)) {
    if (!chatPath || staged) throw new Error("เปิดแชตเดิมแล้วตรวจช็อตค้างในแถบข้างก่อนรันต่อ");
    const open = await extensionApi?.tabs.query({ url: ["https://meta.ai/*", "https://www.meta.ai/*"] });
    const match = findOpenQueueChat(open ?? [], chatPath);
    if (match?.id === undefined) throw new Error("เปิดแชต Meta AI เดิมจากประวัติก่อนกดทำต่อ");
    tabId = match.id;
    tab = match;
  }
  if (generating && generating.resultTabId !== tabId) {
    await updateShot(episode.id, generating.id, { resultTabId: tabId, resultPath: chatPath });
  }
  if (episode.freshChat && episode.shots.every((shot) => shot.status === "pending") && !isMetaHome(tab?.url)) {
    throw new Error("กด New chat ในแท็บ Meta AI เดิม แล้วจึงเริ่มรันจากช็อตแรก");
  }
  const job: QueueJob = {
    id: crypto.randomUUID(),
    episodeId: episode.id,
    tabId,
    chatPath: chatPath ?? metaChatPath(tab?.url),
    autoSend,
    status: "running",
    message: "กำลังเตรียมคิว",
    attemptedShotId: previous?.episodeId === episode.id && staged?.id === previous.attemptedShotId ? previous.attemptedShotId : undefined,
  };
  await alarms?.create(jobAlarm, { periodInMinutes: 0.5 });
  await saveJob(job);
  launch(job);
}

const overlayControl: QueueControl = {
  async enable(jobId) {
    if (active?.id !== jobId || !active.autoSend || active.status !== "running" || !tabControl) {
      throw new Error("เริ่มคิวอัตโนมัติจากแถบข้างก่อนคุมแท็บงาน");
    }
    await tabControl.session.ensure();
  },
  connected(tabId) { return tabControl?.tabId === tabId && tabControl.session.connected; },
  async pause(jobId) { await navigator.locks.request("meta-flow-background-control", () => pauseQueue(jobId)); },
  async resume(episodeId, revision) {
    await navigator.locks.request("meta-flow-background-control", () => startQueue(true, revision, episodeId));
  },
};

runtime?.onMessage.addListener((command, sender, respond) => {
  if (!runtime || sender.id !== runtime.id) return;
  if (command.type === "meta-flow-status-action") {
    if (sender.url !== runtime.getURL(statusPage) || !["status", "toggleChrome", "pauseQueue", "resumeQueue"].includes(command.action)) return;
    void overlaySnapshot(command.action, overlayControl)
      .then((status) => respond({ ok: true, status }), (error) => respond({ ok: false, message: messageOf(error) }));
    return true;
  }
  if (sender.tab) return;
  if (command.type === "meta-flow-open-overlay") {
    void openOverlay(command.tabId, overlayControl)
      .then(() => respond({ ok: true }), (error) => respond({ ok: false, message: messageOf(error) }));
    return true;
  }
  if (!["meta-flow-start-queue", "meta-flow-pause-queue", "meta-flow-restart-episode"].includes(command.type)) return;
  void navigator.locks.request("meta-flow-background-control", async () => {
    if (command.type === "meta-flow-pause-queue") {
      await pauseQueue();
    } else if (command.type === "meta-flow-restart-episode") {
      const job = active ?? await loadQueueJob();
      if (active || job?.status === "running" || job?.status === "pausing") throw new Error("พักคิวให้เรียบร้อยก่อนเริ่มตอนใหม่");
      await navigator.locks.request("meta-flow-queue", async () => {
        const episode = await loadEpisode();
        if (!episode || episode.revision !== command.revision) throw new Error("คิวเพิ่งถูกอัปเดต กรุณาตรวจช็อตแล้วลองอีกครั้ง");
        await saveEpisode(restartEpisode(episode), undefined, episode);
      });
      await storage?.remove(jobKey);
    } else {
      await startQueue(command.autoSend, command.revision);
    }
  }).then(() => respond({ ok: true }), (error) => respond({ ok: false, message: messageOf(error) }));
  return true;
});

void host?.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);
