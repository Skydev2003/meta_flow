import { create } from "zustand";
import { chromeHost, loadQueueJob, queueCommand } from "./background-api";
import { applyMotionPlan, importEpisode, type Episode, type Shot } from "./episode";
import { getStageProgress, reconnectStagedOnMeta, stageOnMeta, stageAttachedOnMeta, submitStagedOnMeta } from "./meta-client";
import { runQueue } from "./run-queue";
import { loadEpisode, loadImage, saveEpisode } from "./storage";

interface Notice { message: string; error?: boolean }

interface QueueState {
  episode?: Episode;
  selectedId?: string;
  busy: boolean;
  running: boolean;
  autoSend: boolean;
  paused: boolean;
  drafts: Record<string, string>;
  startRun: (autoSend?: boolean) => Promise<void>;
  pauseRun: () => void;
  restartRun: () => Promise<boolean>;
  syncBackground: () => Promise<void>;
  editPrompt: (id: string, prompt: string) => void;
  notice?: Notice;
  initialize: () => Promise<void>;
  importFolder: (files: File[]) => Promise<void>;
  importPlan: (file: File) => Promise<void>;
  select: (id: string) => void;
  savePrompt: (prompt: string) => Promise<void>;
  stage: (prompt: string) => Promise<void>;
  stageAttached: (prompt: string) => Promise<void>;
  finish: (prompt: string) => Promise<void>;
  reopen: (prompt: string) => Promise<void>;
  markSent: () => Promise<void>;
  notify: (message: string, error?: boolean) => void;
}

function selected(state: QueueState) {
  const { episode, selectedId } = state;
  const shot = episode?.shots.find((item) => item.id === selectedId);
  if (!episode || !shot) throw new Error("เลือกช็อตก่อน");
  return { episode, shot };
}

function editedPrompt(oldPrompt: string, value: string) {
  const prompt = value.trim();
  if (!prompt) throw new Error("กรอกพรอมต์ก่อน");
  return prompt === oldPrompt ? {} : { prompt, source: "custom" as const };
}

export const useQueue = create<QueueState>((set, get) => {
  function display(episode?: Episode) {
    const next = episode?.shots.find((shot) => shot.status === "generating" || shot.status === "staged")
      ?? episode?.shots.find((shot) => shot.status === "pending") ?? episode?.shots[0];
    set({ episode, selectedId: next?.id });
  }

  async function run(action: () => Promise<void>, initialize = false): Promise<boolean> {
    if (get().busy) return false;
    set({ busy: true, notice: undefined });
    try {
      if (initialize) await action();
      else {
        const synchronized = async () => {
          const latest = await loadEpisode();
          if (latest?.revision !== get().episode?.revision) {
            display(latest);
            throw new Error("คิวถูกอัปเดตจากแถบข้างอีกหน้าต่างแล้ว กรุณาตรวจช็อตและลองอีกครั้ง");
          }
          await action();
        };
        if (navigator.locks) await navigator.locks.request("meta-flow-queue", synchronized);
        else await synchronized();
      }
      return true;
    } catch (error) {
      reportError(error);
      return false;
    } finally {
      set({ busy: false });
    }
  }

  async function update(episode: Episode, notice: string, selectedId?: string) {
    const updated = { ...episode, revision: crypto.randomUUID() };
    await saveEpisode(updated);
    set({ episode: updated, notice: { message: notice }, ...(selectedId ? { selectedId } : {}) });
  }

  function reportError(error: unknown) {
    set({ notice: { error: true, message: error instanceof Error ? error.message : "เกิดข้อผิดพลาด ลองอีกครั้ง" } });
  }

  function forgetDraft(id: string) {
    const drafts = { ...get().drafts };
    delete drafts[id];
    set({ drafts });
  }

  function changeShot(episode: Episode, shot: Shot, changes: Partial<Shot>, message: string, selectedId?: string) {
    return update({ ...episode, shots: episode.shots.map((item) => item.id === shot.id ? { ...item, ...changes } : item) }, message, selectedId);
  }

  async function stageShot(episode: Episode, shot: Shot, prompt: string, tabId?: number, alreadyAttached = false) {
    const changes = editedPrompt(shot.prompt, prompt);
    const image = alreadyAttached ? undefined : await loadImage(shot.id);
    if (!image && !alreadyAttached) throw new Error("ไม่พบภาพต้นทาง ลองนำเข้าโฟลเดอร์อีกครั้ง");
    const receipt = image ? await stageOnMeta(image, prompt.trim(), tabId) : await stageAttachedOnMeta(prompt.trim(), shot.name);
    const next = get().autoSend ? "กำลังรอส่งอัตโนมัติ" : "กด Send บน Meta AI";
    await changeShot(episode, shot, { ...changes, status: "staged", receipt },
      `วางภาพและพรอมต์ของ ${shot.name} แล้ว ${next}`, shot.id);
    forgetDraft(shot.id);
    return receipt;
  }

  async function markSent(id?: string) {
    return run(async () => {
      const { episode } = get();
      const shot = episode?.shots.find((item) => item.id === (id ?? get().selectedId) && item.status === "staged");
      if (!episode || !shot) throw new Error("ไม่พบช็อตที่กำลังรอส่ง");
      const tracked = chromeHost?.storage ? {
        status: "generating" as const, resultTabId: shot.receipt?.tabId, resultOccurrence: shot.receipt?.resultOccurrence,
      } : { status: "sent" as const };
      await changeShot(episode, shot, { ...tracked, receipt: undefined }, `บันทึกว่า ${shot.name} ส่งแล้ว`);
    });
  }

  return {
    busy: false,
    running: false,
    autoSend: false,
    paused: false,
    drafts: {},
    editPrompt: (id, prompt) => set({ drafts: { ...get().drafts, [id]: prompt } }),
    syncBackground: async () => {
      if (!chromeHost?.storage) return;
      const job = await loadQueueJob();
      const episode = await loadEpisode();
      if (!job || job.episodeId !== episode?.id) {
        if (episode && episode.id !== get().episode?.id) {
          display(episode);
          set({ running: false, paused: false, autoSend: false, notice: undefined });
        }
        return;
      }
      const running = job.status === "running" || job.status === "pausing";
      const selectedId = episode.shots.some((shot) => shot.id === get().selectedId) ? get().selectedId : job.shotId ?? episode.shots[0]?.id;
      set({
        episode, selectedId, running,
        paused: job.status === "pausing",
        autoSend: running && job.autoSend,
        notice: { message: job.message, error: job.status === "error" },
      });
    },
    pauseRun: () => {
      if (chromeHost?.storage) {
        void queueCommand({ type: "meta-flow-pause-queue" }).then(get().syncBackground).catch(reportError);
      } else set({ paused: true });
    },
    restartRun: async () => run(async () => {
      const episode = get().episode;
      if (!episode || get().running) throw new Error("พักคิวก่อนเริ่มตอนใหม่");
      await queueCommand({ type: "meta-flow-restart-episode", revision: episode.revision });
      display(await loadEpisode());
      set({
        running: false, paused: false, autoSend: false,
        notice: { message: "คิวพร้อมเริ่มจากช็อตแรก กด New chat ในแท็บ Meta AI เดิม แล้วกดรัน" },
      });
    }, true),
    startRun: async (autoSend = false) => {
      if (get().busy || get().running) return;
      if (chromeHost?.storage) {
        let revision: string | undefined;
        const saved = await run(async () => {
          const { episode, drafts } = get();
          if (!episode) throw new Error("ไม่พบคิว");
          const pendingEdits = episode.shots.filter((shot) => shot.status === "pending" && drafts[shot.id] !== undefined);
          if (pendingEdits.length) {
            if (pendingEdits.some((shot) => !drafts[shot.id].trim())) throw new Error("ตรวจพรอมต์ที่ว่างก่อนเริ่มคิว");
            const shots = episode.shots.map((shot) => shot.status === "pending" && drafts[shot.id] !== undefined
              ? { ...shot, ...editedPrompt(shot.prompt, drafts[shot.id]) } : shot);
            await update({ ...episode, shots }, "บันทึกพรอมต์ก่อนเริ่มคิว");
            pendingEdits.forEach((shot) => forgetDraft(shot.id));
          }
          revision = get().episode?.revision;
        });
        if (!saved || !revision) return;
        await run(async () => {
          await queueCommand({ type: "meta-flow-start-queue", autoSend, revision });
          await get().syncBackground();
        }, true);
        return;
      }
      const staged = get().episode?.shots.find((shot) => shot.status === "staged");
      const next = autoSend ? "กำลังรอส่งอัตโนมัติ" : "กด Send บน Meta AI";
      const message = staged ? `วางภาพและพรอมต์ของ ${staged.name} แล้ว ${next}` : "กำลังเตรียมคิว";
      set({ running: true, autoSend, paused: false, notice: { message } });
      try {
        await runQueue({
          current: () => get().episode,
          isPaused: () => get().paused,
          prepare: async (shot, tabId) => {
            let receipt;
            const success = await run(async () => {
              const { episode, drafts } = get();
              if (!episode) throw new Error("ไม่พบคิว");
              receipt = await stageShot(episode, shot, drafts[shot.id] ?? shot.prompt, tabId);
            });
            if (!success || !receipt) throw new Error(get().notice?.message ?? "วางช็อตไม่สำเร็จ");
            return receipt;
          },
          progress: getStageProgress,
          submit: autoSend ? submitStagedOnMeta : undefined,
          reconnect: async (shot, tabId) => {
            let receipt;
            const success = await run(async () => {
              const { episode } = get();
              const staged = episode?.shots.find((item) => item.id === shot.id && item.status === "staged");
              if (!episode || !staged) throw new Error("ไม่พบช็อตที่กำลังรอส่ง");
              receipt = await reconnectStagedOnMeta(staged.prompt, staged.name, tabId);
              await changeShot(episode, staged, { receipt }, `เชื่อมร่างของ ${staged.name} แล้ว ${next}`);
            });
            if (!success || !receipt) throw new Error(get().notice?.message ?? "เชื่อมร่างไม่ได้");
            return receipt;
          },
          markSent: async (id) => {
            while (get().busy) await new Promise((resolve) => setTimeout(resolve, 100));
            if (!await markSent(id)) throw new Error(get().notice?.message ?? "บันทึกคิวไม่สำเร็จ");
          },
          wait: () => new Promise((resolve) => setTimeout(resolve, 750)),
        });
        set({ notice: { message: get().paused ? "พักคิวแล้ว กดรันคิวเพื่อทำต่อ" : "ส่งช็อตในคิวครบแล้ว เปิดช็อตใดก็ได้เพื่อตรวจหรือแก้พรอมต์" } });
      } catch (error) {
        reportError(error);
      } finally {
        set({ running: false, autoSend: false });
      }
    },
    markSent: async () => { await markSent(); },
    initialize: async () => { await run(async () => display(await loadEpisode()), true); },
    select: (id) => set({ selectedId: id, notice: undefined }),
    notify: (message, error) => set({ notice: { message, error } }),
    importFolder: async (files) => { await run(async () => {
      const imported = await importEpisode(files);
      const { images } = imported;
      const episode = imported.episode;
      const previous = get().episode;
      const sameEpisode = previous?.folder === episode.folder && previous.title === episode.title;
      if (sameEpisode) {
        const priorById = new Map(previous.shots.map((shot) => [shot.id, shot]));
        episode.shots = episode.shots.map((shot) => {
          const prior = priorById.get(shot.id);
          if (!prior) return shot;
          const preservePrompt = prior.source === "custom" || (shot.source === "default" && prior.source === "plan");
          return { ...shot, status: prior.status, receipt: prior.receipt, time: shot.time ?? prior.time,
            resultTabId: prior.resultTabId, resultPath: prior.resultPath, resultOccurrence: prior.resultOccurrence,
            ...(preservePrompt ? { prompt: prior.prompt, source: prior.source } : {}) };
        });
      }
      await saveEpisode(episode, images);
      display(episode);
      set({ drafts: sameEpisode ? get().drafts : {}, notice: { message: `นำเข้า ${episode.shots.length} ช็อตแล้ว` } });
    }); },
    importPlan: async (file) => { await run(async () => {
      const current = get().episode;
      if (!current) return;
      const episode = applyMotionPlan(current, await file.text());
      await update(episode, "โหลดแผนการเคลื่อนไหวแล้ว");
    }); },
    savePrompt: async (prompt) => { await run(async () => {
      const { episode, shot } = selected(get());
      const changes = editedPrompt(shot.prompt, prompt);
      await changeShot(episode, shot, changes, "บันทึกพรอมต์แล้ว");
      forgetDraft(shot.id);
    }); },
    stage: async (prompt) => { await run(async () => {
      const { episode, shot } = selected(get());
      if (episode.shots.some((item) => item.status === "staged")) {
        throw new Error("จัดการช็อตที่รอส่งก่อนวางช็อตใหม่");
      }
      await stageShot(episode, shot, prompt);
    }); },
    stageAttached: async (prompt) => {
      const success = await run(async () => {
        const { episode, shot } = selected(get());
        if (shot.status !== "pending" || episode.shots.some((item) => item.status === "staged")) {
          throw new Error("จัดการช็อตที่รอส่งก่อนใช้ภาพแนบ");
        }
        await stageShot(episode, shot, prompt, undefined, true);
      });
      if (success) await get().startRun();
    },
    finish: async (prompt) => { await run(async () => {
      const { episode, shot } = selected(get());
      const changes = editedPrompt(shot.prompt, prompt);
      const index = episode.shots.indexOf(shot);
      const next = [...episode.shots.slice(index + 1), ...episode.shots.slice(0, index)].find((item) => item.status === "pending");
      await update(
        { ...episode, shots: episode.shots.map((item) => item === shot ? { ...shot, ...changes, status: "done", receipt: undefined } : item) },
        next ? "บันทึกแล้ว เลือกช็อตถัดไปให้แล้ว" : "บันทึกสถานะช็อตแล้ว",
        next?.id,
      );
      forgetDraft(shot.id);
    }); },
    reopen: async (prompt) => { await run(async () => {
      const { episode, shot } = selected(get());
      const changes = editedPrompt(shot.prompt, prompt);
      await changeShot(episode, shot, { ...changes, status: "pending", receipt: undefined, resultOccurrence: undefined }, "บันทึกพรอมต์และนำช็อตกลับเข้าคิวแล้ว");
      forgetDraft(shot.id);
    }); },
  };
});
