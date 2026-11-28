import assert from "node:assert/strict";
import test from "node:test";
import { findOpenQueueChat } from "../src/protocol.ts";

test("resuming with a new tab ID requires the saved Meta AI chat", () => {
  const matching = { id: 37, url: "https://www.meta.ai/prompt/saved?source=history" };
  const tabs = [
    { id: 1, url: "https://meta.ai/prompt/different", active: true },
    { id: 2, url: "https://example.com/prompt/saved", active: true },
    matching,
  ];
  assert.equal(findOpenQueueChat(tabs, "/prompt/saved"), matching);
  assert.equal(findOpenQueueChat(tabs, "/prompt/absent"), undefined);
});

test("resuming with duplicate copies of the saved chat requires a clear target", () => {
  const first = { id: 1, url: "https://meta.ai/prompt/saved" };
  const second = { ...first, id: 2 };
  assert.equal(findOpenQueueChat([first, second], "/prompt/saved"), undefined);
  const selected = { ...second, active: true };
  assert.equal(findOpenQueueChat([first, selected], "/prompt/saved"), selected);
});
