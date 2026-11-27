import type { StageReceipt } from "./protocol";

export type PromptSource = "default" | "plan" | "readme" | "custom";
export type ShotStatus = "pending" | "staged" | "sent" | "generating" | "ready" | "done";

export interface Shot {
  id: string;
  name: string;
  title: string;
  scene?: string;
  stillPrompt?: string;
  time?: string;
  prompt: string;
  source: PromptSource;
  status: ShotStatus;
  receipt?: StageReceipt;
  resultTabId?: number;
  resultPath?: string;
  resultOccurrence?: number;
}

export interface Episode {
  id: string;
  revision: string;
  folder: string;
  title: string;
  shots: Shot[];
  freshChat?: boolean;
}

export interface EpisodeImport {
  episode: Episode;
  images: Map<string, File>;
}

export function restartEpisode(previous: Episode): Episode {
  return {
    ...previous,
    id: crypto.randomUUID(),
    revision: crypto.randomUUID(),
    freshChat: true,
    shots: previous.shots.map((shot) => {
      const next: Shot = { ...shot, status: "pending" };
      delete next.receipt;
      delete next.resultTabId;
      delete next.resultPath;
      delete next.resultOccurrence;
      return next;
    }),
  };
}

export function hasRunnableShots(shots: Shot[]) {
  return shots.some((shot) => ["pending", "staged", "generating"].includes(shot.status))
    || shots.findLast((shot) => ["sent", "ready", "done"].includes(shot.status))?.status === "sent";
}

const imagePattern = /\.(?:png|jpe?g|webp)$/i;
const shotNumber = /^(?:(?:shot|ช็อต)[\s_-]*)?0*(\d+)(?=$|[^\d])/i;
const numberOf = (value: string) => shotNumber.exec(value)?.[1];
const stem = (name: string) => name.replace(/\.[^.]+$/, "");
const relativePath = (file: File) => file.webkitRelativePath || file.name;
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const dialoguePattern = /((?:\bThai lip[ -]sync|บทพูด)\s*:\s*)(?:“([^”]*)”|"([^"]*)")/i;

export function getDialogue(prompt: string) {
  const match = dialoguePattern.exec(prompt);
  return match ? match[2] ?? match[3] : undefined;
}

export function editDialogue(prompt: string, dialogue: string) {
  return prompt.replace(dialoguePattern, (_match, label: string) => `${label}“${dialogue.replace(/[“”]/g, '"')}”`);
}

function readmeVideoPrompts(markdown: string) {
  const sections = markdown.split(/^##\s+/m).slice(1);
  const prompts = new Map<string, string>();
  for (const section of sections) {
    const heading = section.split(/\r?\n/, 1)[0].trim();
    if (!/^(?:พรอมป์วิดีโอ|พรอมต์วิดีโอ|video prompts?)$/i.test(heading)) continue;
    for (const fence of section.matchAll(/^```[^\n]*\n([\s\S]*?)^```[ \t]*\r?$/gm)) {
      for (const block of fence[1].split(/(?=^[ \t]*(?:Use\s+)?`?shot[-_]\d+\.(?:png|jpe?g|webp)\b)/im)) {
        const name = block.trim().match(/^(?:Use\s+)?`?(shot[-_]\d+\.(?:png|jpe?g|webp))\b/i)?.[1];
        if (name) prompts.set(name.toLowerCase(), block.trim());
      }
    }
  }
  return prompts;
}

function tableRows(markdown: string) {
  return markdown.split(/\r?\n/).filter((line) => /^\s*\+?\|/.test(line)).map(
    (line) => line.trim().replace(/^\+?\||\|$/g, "").split(/(?<!\\)\|/).map(
      (cell) => cell.trim().replace(/\\\|/g, "|"),
    ),
  );
}

function stillPrompts(markdown: string) {
  const sections = markdown.split(/^#{2,6}\s+/m).slice(1);
  const result = new Map<string, { title: string; prompt: string }>();
  for (const section of sections) {
    const [heading] = section.split(/\r?\n/, 1);
    const number = numberOf(heading);
    const prompt = section.match(/^```[^\n]*\n([\s\S]*?)^```[ \t]*\r?$/m)?.[1].trim();
    if (number && prompt) {
      const title = heading.slice(shotNumber.exec(heading)?.[0].length).replace(/^[\s·:\-–—]+/, "");
      result.set(number, { title, prompt });
    }
  }
  return result;
}

const videoOpening = "สร้างคลิปวิดีโอจากภาพที่แนบ โดยใช้ภาพนี้เป็นเฟรมแรก รักษาใบหน้า เสื้อผ้า ฉาก แสง และสัดส่วนของภาพต้นทาง";
const videoEnding = "คงรูปแบบช็อตเดียวต่อเนื่อง ไม่ใส่ตัวหนังสือหรือโลโก้";

function videoPrompt(motion?: string) {
  return [videoOpening, motion ?? "ให้ตัวละครและฉากเคลื่อนไหวเล็กน้อยอย่างเป็นธรรมชาติ คงมุมกล้องเดิม", videoEnding].join("\n\n");
}

export function applyMotionPlan(episode: Episode, markdown: string): Episode {
  const motions = new Map<string, { time: string; motion: string }>();
  let motionColumn = -1;
  let timeColumn = -1;
  let shotColumn = -1;
  for (const cells of tableRows(markdown)) {
    const header = cells.findIndex((cell) => /การเคลื่อนไหว|^(motion|action|video prompt)$/i.test(cell));
    if (header >= 0) {
      motionColumn = header;
      timeColumn = cells.findIndex((cell) => /^(เวลา|time|duration)$/i.test(cell));
      shotColumn = cells.findIndex((cell) => /^(ช็อต|shot)$/i.test(cell));
      continue;
    }
    const number = numberOf(cells[shotColumn] ?? "");
    if (number && cells[motionColumn]) {
      motions.set(number, { time: cells[timeColumn] ?? "", motion: cells[motionColumn] });
    }
  }
  let matched = 0;
  const shots = episode.shots.map((shot): Shot => {
    const plan = motions.get(numberOf(stem(shot.name)) ?? "");
    if (!plan) return shot;
    matched++;
    if (shot.source === "custom" || shot.source === "readme" || shot.status !== "pending") return { ...shot, time: plan.time };
    return { ...shot, time: plan.time, prompt: videoPrompt(plan.motion), source: "plan" };
  });
  if (!matched) throw new Error("ไม่พบช็อตที่ตรงกันในตารางแผนการเคลื่อนไหว");
  return { ...episode, shots };
}

export async function importEpisode(files: File[]): Promise<EpisodeImport> {
  const imageFiles = files.filter((file) => imagePattern.test(file.name) && !relativePath(file).split("/").some((part) => part.startsWith(".")))
    .sort((left, right) => byName.compare(relativePath(left), relativePath(right)));
  if (!imageFiles.length) throw new Error("ไม่พบภาพ PNG, JPG หรือ WebP ในโฟลเดอร์นี้");

  const folder = relativePath(imageFiles[0]).split("/").slice(0, -1)[0] ?? "ภาพต้นทาง";
  const readme = files.find((file) => /^readme\.md$/i.test(file.name) && relativePath(file).split("/").length <= 2);
  const markdown = await readme?.text() ?? "";
  const descriptions = stillPrompts(markdown);
  const videoPrompts = readmeVideoPrompts(markdown);
  const rows = new Map<string, string[]>();
  for (const row of tableRows(markdown)) {
    const link = row[0]?.match(/\]\(([^/)]+\.(?:png|jpe?g|webp))\)/i)?.[1];
    if (link) rows.set(link.toLowerCase(), row);
  }

  const fileIndex = new Map(files.map((file) => [relativePath(file).toLowerCase(), file]));
  const shots = await Promise.all(imageFiles.map(async (file): Promise<Shot> => {
    const id = relativePath(file);
    const sidecar = fileIndex.get(`${stem(id).toLowerCase()}.video.txt`);
    const custom = (await sidecar?.text())?.trim();
    const description = descriptions.get(numberOf(stem(file.name)) ?? "");
    const row = rows.get(file.name.toLowerCase());
    const video = videoPrompts.get(file.name.toLowerCase());
    return {
      id,
      name: file.name,
      title: description?.title || row?.[2] || stem(file.name),
      scene: row?.[1],
      stillPrompt: description?.prompt,
      prompt: custom || video || videoPrompt(),
      source: custom ? "custom" : video ? "readme" : "default",
      status: "pending",
    };
  }));

  const id = crypto.randomUUID();
  let episode = { id, revision: id, folder, title: markdown.match(/^#\s+(.+)$/m)?.[1].trim() || folder, shots };
  const plan = files.find((file) => /(?:^|-)shot-list\.md$/i.test(file.name) && relativePath(file).split("/").length <= 2);
  if (plan) episode = applyMotionPlan(episode, await plan.text());
  return { episode, images: new Map(imageFiles.map((file) => [relativePath(file), file])) };
}
