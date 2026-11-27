import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { applyMotionPlan, editDialogue, getDialogue, importEpisode, restartEpisode, type Episode } from "../src/episode.ts";

function file(name: string, contents: BlobPart = "data", folder = "ep-01-frames") {
  const asset = new File([contents], name);
  return Object.assign(asset, { webkitRelativePath: `${folder}/${name}` });
}

test("matches numbered Thai headings and sorts images naturally", async () => {
  const { episode, images } = await importEpisode([
    file("shot-10.png"), file("shot-02.png"), file(".DS_Store"),
    file("README.md", "# ตอน 01\n\n+| [02](shot-02.png) | ห้อง | รายละเอียด |\n\n### ช็อต 02 · ประตู\n\n```text\nCreate a still.\n```"),
  ]);
  assert.deepEqual(episode.shots.map((shot) => shot.name), ["shot-02.png", "shot-10.png"]);
  assert.equal(episode.shots[0].title, "ประตู");
  assert.equal(episode.shots[0].scene, "ห้อง");
  assert.equal(episode.shots[0].stillPrompt, "Create a still.");
  assert.match(episode.shots[0].prompt, /วิดีโอ/);
  assert.doesNotMatch(episode.shots[0].prompt, /Create a still/);
  assert.equal(images.size, 2);
});

test("uses video sidecars and matches motion plans by shot without replacing custom prompts", async () => {
  const { episode } = await importEpisode([
    file("shot-01.png"), file("shot-02.png"), file("shot-01.video.txt", "Custom motion"),
    file("ep-01-shot-list.md", "| ช็อต | เวลา | ภาพต้นทาง | การเคลื่อนไหวหรือเสียงในคลิป |\n|---|---|---|---|\n| 01 | 00:00–00:06 | ภาพ | ก้าว |\n| 02 | 00:06–00:15 | ภาพ | หันหน้า |"),
  ]);
  assert.equal(episode.shots[0].prompt, "Custom motion");
  assert.match(episode.shots[1].prompt, /หันหน้า/);
  assert.equal(episode.shots[1].time, "00:06–00:15");
  assert.throws(() => applyMotionPlan(episode, "| 02 | 00:06–00:15 | ภาพ | หันหน้า |"), /ตาราง/);
});

test("pairs README video prompts by filename and edits only the spoken line", async () => {
  const { episode } = await importEpisode([
    file("shot-02.png"), file("shot-04.png"),
    file("README.md", [
      "# ตอน 01", "## พรอมป์วิดีโอ", "```text",
      "Use shot-04.png as the first frame. Thai lip sync: “พูดตามบท” Only Phop speaks.",
      "", "Use shot-02.png as the first frame. No dialogue.", "```",
      "## พรอมป์สร้างภาพต้นทาง", "### ช็อต 04 · ฉาก", "```text", "Create a still.", "```",
    ].join("\n")),
  ]);
  const [silent, spoken] = episode.shots;
  assert.equal(silent.source, "readme");
  assert.match(silent.prompt, /shot-02\.png/);
  assert.equal(spoken.stillPrompt, "Create a still.");
  assert.equal(getDialogue(spoken.prompt), "พูดตามบท");
  assert.equal(editDialogue(spoken.prompt, "บทใหม่"), spoken.prompt.replace("พูดตามบท", "บทใหม่"));
  assert.equal(getDialogue(silent.prompt), undefined);
});

test("rejects folders without supported images", async () => {
  await assert.rejects(importEpisode([file("README.md")]), /ไม่พบภาพ/);
});

test("imports the supplied production folder and matches the companion plan", { skip: !process.env.META_FLOW_FIXTURE }, async () => {
  const folder = process.env.META_FLOW_FIXTURE!;
  const files = await Promise.all((await readdir(folder)).map(async (name) => {
    const data = await readFile(join(folder, name));
    return file(name, new Uint8Array(data));
  }));
  const { episode } = await importEpisode(files);
  const result = applyMotionPlan(episode, await readFile(join(folder, "../ep-01-shot-list.md"), "utf8"));
  assert.equal(result.shots.length, 8);
  assert.ok(result.shots.every((shot) => shot.stillPrompt && shot.scene && shot.time && shot.source === "readme"));
  assert.match(result.shots[4].prompt, /shot-05\.png/);
  assert.deepEqual(result.shots.filter((shot) => getDialogue(shot.prompt)).map((shot) => shot.name), ["shot-04.png", "shot-06.png", "shot-07.png", "shot-08.png"]);
});

test("restarting an episode preserves images and edited prompts but clears submission tracking", () => {
  const original: Episode = {
    id: "old-run", revision: "old-revision", folder: "ep-01-frames", title: "Episode 1",
    shots: [
      { id: "still-1", name: "shot-01.png", title: "Opening", scene: "Bedroom", prompt: "Edited dialogue", source: "custom",
        status: "ready", resultTabId: 5, resultPath: "/prompt/old", resultOccurrence: 2 },
      { id: "still-2", name: "shot-02.png", title: "Next shot", prompt: "Second line", source: "readme",
        status: "staged", receipt: { tabId: 5, token: "old" } },
    ],
  };

  const next = restartEpisode(original);
  assert.notEqual(next.id, original.id);
  assert.notEqual(next.revision, original.revision);
  assert.equal(next.freshChat, true);
  assert.equal(next.folder, original.folder);
  assert.deepEqual(next.shots, [
    { id: "still-1", name: "shot-01.png", title: "Opening", scene: "Bedroom", prompt: "Edited dialogue", source: "custom", status: "pending" },
    { id: "still-2", name: "shot-02.png", title: "Next shot", prompt: "Second line", source: "readme", status: "pending" },
  ]);
  assert.equal(original.shots[0].status, "ready");
});
