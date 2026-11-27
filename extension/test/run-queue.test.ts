import assert from "node:assert/strict";
import test from "node:test";
import type { Episode } from "../src/episode.ts";
import { runQueue } from "../src/run-queue.ts";

test("auto submits one shot at a time and records it only after acknowledgment", async () => {
  const events: string[] = [];
  const episode = {
    shots: ["01", "02"].map((id) => ({ id, status: "pending" })),
  } as Episode;
  await runQueue({
    current: () => episode,
    isPaused: () => false,
    prepare: async (shot) => {
      events.push("prepare " + shot.id);
      return { tabId: 1, token: shot.id };
    },
    submit: async ({ token }) => {
      events.push("submit " + token);
      return "sent";
    },
    progress: async () => { throw new Error("automatic mode must request submission"); },
    markSent: async (id) => {
      events.push("record " + id);
      episode.shots.find((shot) => shot.id === id)!.status = "sent";
    },
    wait: async () => {},
  });
  assert.deepEqual(events, ["prepare 01", "submit 01", "record 01", "prepare 02", "submit 02", "record 02"]);
});

test("pausing during staging prevents automatic submission of that draft", async () => {
  let paused = false;
  const episode = { shots: [{ id: "01", status: "pending" }] } as Episode;
  await runQueue({
    current: () => episode,
    isPaused: () => paused,
    prepare: async () => {
      paused = true;
      return { tabId: 1, token: "01" };
    },
    submit: async () => { throw new Error("paused run must not send"); },
    progress: async () => { throw new Error("paused run must not poll"); },
    markSent: async () => { throw new Error("paused run must not mark unsent work"); },
    wait: async () => {},
  });
});

test("a sent shot blocks the next shot until its video is confirmed, and resumes without resending", async () => {
  const episode = { shots: [{ id: "01", status: "generating" }, { id: "02", status: "pending" }] } as Episode;
  const events: string[] = [];
  let polls = 0;
  await runQueue({
    current: () => episode,
    isPaused: () => false,
    prepare: async (shot) => {
      assert.equal(episode.shots[0].status, "ready");
      events.push("prepare " + shot.id);
      return { tabId: 1, token: shot.id };
    },
    progress: async () => "sent",
    markSent: async (id) => {
      events.push("sent " + id);
      episode.shots.find((shot) => shot.id === id)!.status = "generating";
    },
    result: async (shot) => {
      events.push("result " + shot.id);
      return shot.id === "01" && ++polls < 3 ? "waiting" : "ready";
    },
    markReady: async (id) => {
      events.push("ready " + id);
      episode.shots.find((shot) => shot.id === id)!.status = "ready";
    },
    wait: async () => {},
  });
  assert.deepEqual(events, ["result 01", "result 01", "result 01", "ready 01", "prepare 02", "sent 02", "result 02", "ready 02"]);
});
