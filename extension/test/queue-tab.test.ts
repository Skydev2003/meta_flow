import assert from "node:assert/strict";
import test from "node:test";
import { keepQueueTabActive, type QueueDebugger } from "../src/queue-tab.ts";

function fixture() {
  type Detach = Parameters<QueueDebugger["onDetach"]["addListener"]>[0];
  const events: string[] = [];
  const listeners = new Set<Detach>();
  const api: QueueDebugger = {
    async attach({ tabId }) { events.push(`attach:${tabId}`); },
    async sendCommand({ tabId }, method) { events.push(`${method}:${tabId}`); },
    async detach({ tabId }) { events.push(`detach:${tabId}`); },
    onDetach: {
      addListener(listener) { listeners.add(listener); },
      removeListener(listener) { listeners.delete(listener); },
    },
  };
  return { api, events, listeners };
}

test("the queue wakes only its Chrome tab and releases it on completion", async () => {
  const { api, events, listeners } = fixture();
  const session = keepQueueTabActive(api, 23, async () => { events.push("verify"); });
  assert.equal(session.connected, false);
  await Promise.all([session.ensure(), session.ensure()]);
  assert.equal(session.connected, true);
  assert.deepEqual(events, [
    "verify", "attach:23", "verify", "Page.setWebLifecycleState:23", "verify", "Emulation.setFocusEmulationEnabled:23",
  ]);
  await session.close();
  assert.equal(session.connected, false);
  assert.equal(events.at(-1), "detach:23");
  assert.equal(listeners.size, 0);
});

test("the queue detaches when the tab navigates before emulation", async () => {
  const { api, events } = fixture();
  const session = keepQueueTabActive(api, 23, async () => {
    if (events.length) throw new Error("แชตเปลี่ยน");
  });
  await assert.rejects(session.ensure(), /แชตเปลี่ยน/);
  await session.close();
  assert.deepEqual(events, ["attach:23", "detach:23"]);
});

test("a manually disconnected session stops without reconnecting", async () => {
  const { api, events, listeners } = fixture();
  const session = keepQueueTabActive(api, 23, async () => {});
  await session.ensure();
  for (const listener of listeners) listener({ tabId: 23 });
  assert.equal(session.connected, false);
  await assert.rejects(session.ensure(), /การทำงานเบื้องหลังถูกตัด/);
  await session.close();
  assert.equal(events.filter((event) => event.startsWith("attach:")).length, 1);
  assert.equal(listeners.size, 0);
});
