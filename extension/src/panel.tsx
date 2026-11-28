"use client";

import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { chromeHost, openFloatingPanel, watchQueueJob } from "./background-api";
import { editDialogue, getDialogue, hasRunnableShots, type Shot } from "./episode";
import { Icon } from "./icons";
import { openMeta } from "./meta-client";
import { useQueue } from "./queue-store";
import { loadImage } from "./storage";
import "./panel.css";

const statuses = { pending: "รอวาง", staged: "รอส่ง", sent: "ส่งไว้ก่อนหน้า", generating: "รอวิดีโอ", ready: "คลิปพร้อม", done: "ตรวจแล้ว" };
const sources = { default: "พรอมต์พื้นฐาน", plan: "จากแผนช็อต", readme: "จาก README.md", custom: "พรอมต์กำหนดเอง" };

function useImage(id: string, revision: string) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    let active = true;
    let objectUrl: string | undefined;
    void loadImage(id).then((file) => {
      if (!active || !file) return;
      objectUrl = URL.createObjectURL(file);
      setUrl(objectUrl);
    }).catch(() => { if (active) setUrl(""); });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id, revision]);
  return url;
}

function ShotPreview({ shot, revision }: { shot: Shot; revision: string }) {
  const url = useImage(shot.id, revision);
  return <div className="shot-preview">{url && (
    // The frame is a browser-local object URL, outside image optimization.
    // eslint-disable-next-line @next/next/no-img-element
    <img src={url} alt={shot.title} />
  )}</div>;
}

function ShotEditor({ shot, revision }: { shot: Shot; revision: string }) {
  const prompt = useQueue((state) => state.drafts[shot.id] ?? shot.prompt);
  const editPrompt = useQueue((state) => state.editPrompt);
  const dialogue = getDialogue(prompt);
  const busy = useQueue((state) => state.busy);
  const running = useQueue((state) => state.running);
  const autoSend = useQueue((state) => state.autoSend);
  const save = useQueue((state) => state.savePrompt);
  const stage = useQueue((state) => state.stage);
  const stageAttached = useQueue((state) => state.stageAttached);
  const finish = useQueue((state) => state.finish);
  const reopen = useQueue((state) => state.reopen);
  const markSent = useQueue((state) => state.markSent);
  const notify = useQueue((state) => state.notify);

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt.trim());
      notify("คัดลอกพรอมต์แล้ว");
    } catch {
      notify("คัดลอกอัตโนมัติไม่ได้ เลือกข้อความในช่องพรอมต์เพื่อคัดลอก", true);
    }
  }

  return (
    <section className="editor" aria-labelledby="shot-title">
      <div className="shot-heading">
        <ShotPreview shot={shot} revision={revision} />
        <div>
          <span className={`shot-status ${shot.status}`}>{statuses[shot.status]}</span>
          <h2 id="shot-title">{shot.title}</h2>
          <p>{shot.name}</p>
          {(shot.scene || shot.time) && <p>{[shot.scene, shot.time].filter(Boolean).join(" · ")}</p>}
        </div>
      </div>
      <div className="prompt-label">
        <label htmlFor="video-prompt">พรอมต์วิดีโอ</label>
        <span>{sources[shot.source]}</span>
      </div>
      <textarea id="video-prompt" dir="auto" value={prompt} disabled={busy} onChange={(event) => editPrompt(shot.id, event.target.value)} />
      {dialogue !== undefined && (
        <div className="dialogue">
          <label htmlFor="shot-dialogue">บทพูดในช็อต</label>
          <textarea id="shot-dialogue" rows={2} dir="auto" value={dialogue} disabled={busy}
            onChange={(event) => editPrompt(shot.id, editDialogue(prompt, event.target.value))} />
        </div>
      )}
      <div className="editor-tools">
        <button className="quiet" onClick={() => void copy()} disabled={busy || !prompt.trim()}><Icon name="copy" size={15} /> คัดลอก</button>
        <button className="quiet" onClick={() => void save(prompt)} disabled={busy || running || !prompt.trim() || prompt.trim() === shot.prompt}>บันทึกพรอมต์</button>
      </div>
      {shot.stillPrompt && <details className="still"><summary>ดูพรอมต์ภาพต้นทาง</summary><p dir="auto">{shot.stillPrompt}</p></details>}
      <div className="actions">
        {shot.status === "pending" ? (
          <>
            <button className="secondary" disabled={busy || running || !prompt.trim()} onClick={() => void stage(prompt)}>
              วางภาพและพรอมต์ <Icon name="arrow" />
            </button>
            <button className="quiet" disabled={busy || running || !prompt.trim()} onClick={() => void stageAttached(prompt)}>
              ใช้ภาพที่แนบแล้ว
            </button>
            <button className="quiet" disabled={busy || running || !prompt.trim()} onClick={() => void finish(prompt)}>ทำเครื่องหมายว่าตรวจแล้ว</button>
          </>
        ) : shot.status === "staged" ? (
          <>
            <p>{autoSend ? "กำลังส่งช็อตนี้ผ่าน Meta AI อัตโนมัติ" : "ตรวจภาพและพรอมต์ใน Meta AI แล้วกด Send"}</p>
            {!running && <button className="secondary" disabled={busy} onClick={() => void markSent()}>บันทึกว่าส่งแล้ว</button>}
            <button className="quiet" disabled={busy || running || !prompt.trim()} onClick={() => void reopen(prompt)}>บันทึกพรอมต์และเข้าคิวใหม่</button>
          </>
        ) : shot.status === "generating" ? (
          <p>กำลังรอวิดีโอของช็อตนี้ในแชต Meta AI</p>
        ) : (
          <>
            <button className="secondary" disabled={busy || running || !prompt.trim()} onClick={() => void reopen(prompt)}>บันทึกพรอมต์และเข้าคิวใหม่</button>
            {(shot.status === "sent" || shot.status === "ready") && <button className="quiet" disabled={busy || running || !prompt.trim()} onClick={() => void finish(prompt)}><Icon name="check" /> ตรวจคลิปแล้ว</button>}
          </>
        )}
      </div>
    </section>
  );
}

export function Panel() {
  const folderInput = useRef<HTMLInputElement>(null);
  const planInput = useRef<HTMLInputElement>(null);
  const shotList = useRef<HTMLUListElement>(null);
  const episode = useQueue((state) => state.episode);
  const selectedId = useQueue((state) => state.selectedId);
  const busy = useQueue((state) => state.busy);
  const running = useQueue((state) => state.running);
  const autoSend = useQueue((state) => state.autoSend);
  const paused = useQueue((state) => state.paused);
  const startRun = useQueue((state) => state.startRun);
  const pauseRun = useQueue((state) => state.pauseRun);
  const restartRun = useQueue((state) => state.restartRun);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const notice = useQueue((state) => state.notice);
  const select = useQueue((state) => state.select);
  const importFolder = useQueue((state) => state.importFolder);
  const importPlan = useQueue((state) => state.importPlan);
  const initialize = useQueue((state) => state.initialize);
  const syncBackground = useQueue((state) => state.syncBackground);
  const notify = useQueue((state) => state.notify);
  const selected = episode?.shots.find((shot) => shot.id === selectedId);
  const done = episode?.shots.filter((shot) => shot.status === "done").length ?? 0;
  const ready = episode?.shots.filter((shot) => shot.status === "ready" || shot.status === "done").length ?? 0;
  const hasProgress = episode?.shots.some((shot) => shot.status !== "pending");
  const canRun = !busy && episode && (chromeHost?.storage ? hasRunnableShots(episode.shots)
    : episode.shots.some((shot) => shot.status === "pending" || shot.status === "staged"));

  useEffect(() => {
    const synchronize = () => void syncBackground().catch(() => {});
    const unwatch = watchQueueJob(synchronize);
    void initialize().then(synchronize);
    return unwatch;
  }, [initialize, syncBackground]);

  useEffect(() => {
    const list = shotList.current;
    const button = list?.querySelector('[aria-current="true"]');
    if (!list || !button) return;
    const item = button.getBoundingClientRect();
    const viewport = list.getBoundingClientRect();
    if (item.top < viewport.top) list.scrollTop += item.top - viewport.top;
    else if (item.bottom > viewport.bottom) list.scrollTop += item.bottom - viewport.bottom;
    if (item.left < viewport.left) list.scrollLeft += item.left - viewport.left;
    else if (item.right > viewport.right) list.scrollLeft += item.right - viewport.right;
  }, [selectedId]);

  function readFolder(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length) void importFolder(files);
  }

  function readPlan(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void importPlan(file);
  }

  return (
    <main className="meta-flow">
      <header className="topbar">
        <div className="brand"><span><Icon name="film" size={19} /></span> Meta Flow</div>
        <div className="top-actions">
          {chromeHost?.storage && <button className="secondary" onClick={() => void openFloatingPanel().catch((error: Error) => notify(error.message, true))}><Icon name="window" size={16} /> หน้าต่างลอย</button>}
          <button className="quiet meta-link" onClick={() => void openMeta().catch(() => notify("เปิดแท็บ Meta AI ไม่สำเร็จ", true))}>Meta AI <Icon name="external" size={15} /></button>
        </div>
      </header>
      <input ref={folderInput} type="file" webkitdirectory="" multiple hidden aria-label="โฟลเดอร์ภาพต้นทาง" onChange={readFolder} />
      <input ref={planInput} type="file" accept=".md,text/markdown" hidden aria-label="ไฟล์แผนช็อต" onChange={readPlan} />
      <div className="workspace">
        <div className="episode-header">
          <h1>{episode?.title ?? "คิวสร้างคลิป"}</h1>
          <p>{episode ? episode.folder : "จัดภาพต้นทางและพรอมต์เป็นช็อตสำหรับ Meta AI"}</p>
        </div>
        <div className="feedback" aria-live="polite" aria-atomic="true">
          {busy ? <p>กำลังดำเนินการ…</p> : notice && <p className={notice.error ? "error" : ""}>{notice.message}</p>}
        </div>
        {episode && selected ? (
          <div className="workspace-grid">
            <section className="run-desk" aria-label="การควบคุมคิว">
              <div className="run-summary">
                <span className={`run-dot ${running ? "active" : ""}`} aria-hidden="true" />
                <span>{running ? (paused ? "กำลังพักคิว" : "กำลังรันคิว") : "การส่งช็อต"}</span>
                <strong>คลิปพร้อม {ready} / {episode.shots.length}</strong>
              </div>
              <progress aria-label="คลิปวิดีโอที่พร้อม" max={episode.shots.length} value={ready} />
              <div className="run-controls">
                {running ? (
                  <button className="secondary" disabled={paused} onClick={pauseRun}>{paused ? "กำลังพักคิว…" : "พักคิว"}</button>
                ) : (
                  <button className="primary" disabled={!canRun} onClick={() => void startRun(true)}><Icon name="play" size={16} /> {hasProgress && canRun ? "ทำต่ออัตโนมัติ" : "รันและส่งอัตโนมัติ"}</button>
                )}
                {running && !autoSend && <p>รอให้กด Send ใน Meta AI</p>}
              </div>
              {running && autoSend && chromeHost?.storage && <p className="run-hint">ใช้ปุ่มย่อ Chrome ในหน้าต่างลอยเพื่อรันเบื้องหลัง</p>}
              {!running && (canRun || (chromeHost?.storage && hasProgress)) && (
                <details className="run-options">
                  <summary>ตัวเลือกคิว</summary>
                  <div className="run-controls">
                    <button className="secondary" disabled={!canRun} onClick={() => void startRun()}>ตรวจทีละช็อต</button>
                    {chromeHost?.storage && hasProgress &&
                      <button className="secondary" disabled={busy} aria-expanded={confirmRestart} onClick={() => setConfirmRestart(!confirmRestart)}>เริ่มตอนใหม่</button>}
                  </div>
                  {confirmRestart && hasProgress && (
                    <div className="restart-box">
                      <p>นำทุกช็อตกลับเข้าคิวจากช็อตแรก โดยเก็บภาพต้นทางและพรอมต์ที่แก้ไว้</p>
                      <div className="run-controls">
                        <button className="primary" disabled={busy} onClick={() => {
                          void restartRun().then((ok) => { if (ok) setConfirmRestart(false); });
                        }}>ตั้งคิวจากช็อตแรก</button>
                        <button className="secondary" disabled={busy} onClick={() => setConfirmRestart(false)}>ยกเลิก</button>
                      </div>
                    </div>
                  )}
                </details>
              )}
            </section>
            <section className="queue" aria-labelledby="queue-title">
              <div className="queue-head">
                <h2 id="queue-title">ช็อตในตอน</h2>
                <span>ตรวจแล้ว {done} / {episode.shots.length}</span>
              </div>
              <div className="shot-strip" aria-label="เลือกช็อตตามลำดับ">
                {episode.shots.map((shot, index) => (
                  <button key={shot.id} type="button" title={shot.title} aria-label={`ช็อต ${index + 1} ${shot.title}`}
                    aria-pressed={selectedId === shot.id} disabled={busy} onClick={() => select(shot.id)}>
                    <span>{String(index + 1).padStart(2, "0")}</span>
                    <span className={`strip-dot ${shot.status}`} aria-hidden="true" />
                  </button>
                ))}
              </div>
              <ul className="shot-list" ref={shotList}>
                {episode.shots.map((shot, index) => (
                  <li key={shot.id}>
                    <button disabled={busy} aria-current={selectedId === shot.id ? "true" : undefined} onClick={() => select(shot.id)}>
                      <span className="shot-number">{String(index + 1).padStart(2, "0")}</span>
                      <span className="shot-name">{shot.title}</span>
                      <span className={`shot-status status-pill ${shot.status}`}>{statuses[shot.status]}</span>
                    </button>
                  </li>
                ))}
              </ul>
              <div className="queue-tools">
                <button className="secondary" disabled={busy || running} onClick={() => planInput.current?.click()}>โหลดแผนช็อต</button>
                <button className="quiet" disabled={busy || running} onClick={() => folderInput.current?.click()}>เลือกโฟลเดอร์</button>
              </div>
            </section>
            <ShotEditor key={selected.id} shot={selected} revision={episode.id} />
          </div>
        ) : (
          <section className="empty">
            <div className="film-mark"><Icon name="film" size={37} /></div>
            <h2>เริ่มจากโฟลเดอร์ภาพ</h2>
            <p>เลือกรูปทั้งตอนในครั้งเดียว ระบบเรียงภาพตามชื่อไฟล์และจับคู่รายละเอียดจาก README.md ให้อัตโนมัติ</p>
            <button className="primary" disabled={busy} onClick={() => folderInput.current?.click()}><Icon name="folder" /> เลือกโฟลเดอร์</button>
            <p className="formats">PNG, JPG, WebP</p>
          </section>
        )}
      </div>
    </main>
  );
}
