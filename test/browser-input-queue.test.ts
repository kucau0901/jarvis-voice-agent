import { test } from "node:test";
import assert from "node:assert/strict";
import { BrowserInputQueue, type ViewEvent } from "../src/app/ui/browser-input.ts";

const mouse = (type: string, x: number): ViewEvent => ({ kind: "mouse", type, x, y: 10 });
const next = () => new Promise<void>((resolve) => setTimeout(resolve, 40));

test("a quick tap and dense drag use one small request per gesture", async () => {
  const sent: ViewEvent[][] = [];
  const q = new BrowserInputQueue(async (events) => { sent.push(events); }, () => {});
  q.add([mouse("down", 10), mouse("up", 10)]);
  await next();
  q.add([mouse("down", 10)]);
  for (let x = 11; x < 500; x++) q.add([mouse("move", x)]);
  q.add([mouse("up", 500)]);
  await next();
  assert.deepEqual(sent, [[mouse("down", 10), mouse("up", 10)], [mouse("down", 10), mouse("move", 499), mouse("up", 500)]]);
});

test("a slow POST cannot reorder release, typing and Enter", async () => {
  const sent: ViewEvent[][] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const q = new BrowserInputQueue(async (events) => { sent.push(events); if (sent.length === 1) await gate; }, () => {});
  q.add([mouse("down", 10)]);
  await next();
  const after = [mouse("up", 10), { kind: "text", text: "synthetic test" }, { kind: "key", key: "Enter" }];
  q.add(after);
  assert.equal(sent.length, 1);
  release();
  await next();
  assert.deepEqual(sent, [[mouse("down", 10)], after]);
});

test("unconfirmed typing never sends the queued submission or retries the text", async () => {
  const sent: ViewEvent[][] = [];
  const results: boolean[] = [];
  let fail!: () => void;
  const gate = new Promise<never>((_, reject) => { fail = () => reject(new Error("synthetic fault")); });
  const q = new BrowserInputQueue(async (events) => { sent.push(events); await gate; }, (result) => { results.push(result); });
  q.add([{ kind: "text", text: "synthetic test" }]);
  await next();
  q.add([{ kind: "key", key: "Enter" }]);
  fail();
  await next();
  assert.equal(sent.length, 1);
  assert.deepEqual(results, [true]);
});

test("respects both HTTP limits while preserving keyboard order", async () => {
  const sent: ViewEvent[][] = [];
  const q = new BrowserInputQueue(async (events) => { sent.push(events); }, () => {});
  const many = Array.from({ length: 120 }, (_, i) => ({ kind: "text", text: i < 10 ? "\0".repeat(2000) : String(i) }));
  q.add(many);
  await next();
  assert.ok(sent.length > 1);
  assert.deepEqual(sent.flat(), many);
  for (const events of sent) {
    assert.ok(events.length <= 80);
    assert.ok(new TextEncoder().encode(JSON.stringify({ events })).length < 32_768);
  }
});

test("later keys or Enter cannot resume typing after uncertain delivery", async () => {
  const sent: ViewEvent[][] = [];
  const q = new BrowserInputQueue(async (events) => {
    sent.push(events);
    if (sent.length === 1) throw new Error("synthetic fault");
  }, () => {});
  const enter = { kind: "key", key: "Enter" };
  q.add([{ kind: "text", text: "fixture" }]);
  await next();
  assert.equal(q.typingPaused, true);
  q.add([{ kind: "text", text: "queued repeat" }, enter, { kind: "wheel", x: 5, y: 5, dy: 10 }]);
  await next();
  assert.deepEqual(sent[1].map((e) => e.kind), ["wheel"]);
  assert.equal(q.typingPaused, true);
  q.rearm();
  q.add([enter]);
  await next();
  assert.deepEqual(sent[2], [enter]);
});
