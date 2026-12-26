import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import extension from "../extensions/pi-post.ts";
import { sessionAddress } from "../src/address.ts";
import { peek } from "../src/mailbox.ts";
import { readRecord } from "../src/registry.ts";
import { onSettled } from "../src/report.ts";

const PARENT = "s-bbbbbbbbbbbb";
const SELF = sessionAddress("worker-session");
const VARS = ["PI_POST_DIR", "PI_POST_PARENT", "PI_POST_EXPECT_REPORT", "PI_SESSION_ADDRESS"];

/** A worker on a fake pi; `start` again on the same entries models a resume. */
async function worker(
  run: (w: any) => Promise<void>,
  { expect = true, mode = "tui" }: { expect?: boolean; mode?: string } = {},
) {
  const old = VARS.map((key) => [key, process.env[key]] as const);
  const root = mkdtempSync(join(tmpdir(), "post-report-"));
  const entries: any[] = [];
  const nudges: any[] = [];
  let handlers = new Map<string, (...args: any[]) => Promise<void>>();
  let send: any;
  const ctx = {
    cwd: root, mode, hasUI: false,
    sessionManager: { getSessionId: () => "worker-session", getEntries: () => entries, getSessionFile: () => undefined },
  };
  const start = async () => {
    handlers = new Map();
    extension({
      on: (name: string, handler: any) => handlers.set(name, handler),
      appendEntry: (customType: string, data: unknown) => entries.push({ type: "custom", customType, data }),
      sendMessage: (message: any, options: any) => nudges.push({ message, options }),
      getSessionName: () => "worker",
      registerTool: (tool: any) => { if (tool.name === "send_message") send = tool; },
      registerCommand: () => {}, registerMessageRenderer: () => {},
    } as unknown as ExtensionAPI);
    await handlers.get("session_start")!({}, ctx);
  };
  const stop = () => handlers.get("session_shutdown")!({}, ctx);
  try {
    process.env.PI_POST_DIR = root;
    process.env.PI_POST_PARENT = PARENT;
    if (expect) process.env.PI_POST_EXPECT_REPORT = "1"; else delete process.env.PI_POST_EXPECT_REPORT;
    await start();
    assert.equal(process.env.PI_POST_EXPECT_REPORT, undefined, "children must not inherit it");
    await run({
      nudges, entries, start, stop,
      settle: (aborted = false) => handlers.get("agent_settled")!({ aborted }, ctx),
      send: (to: string) => send.execute("id", { to, body: "report" }, undefined, undefined, ctx),
      notices: () => peek(root, PARENT).map((m) => m.body),
      stalledAt: () => readRecord(root, SELF)?.stalledAt,
    });
  } finally {
    await stop();
    for (const [key, value] of old) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
}

test("one reminder, then one notice to the parent and a stalled record; a report clears it", () => worker(async (w) => {
  await w.settle();
  assert.equal(w.nudges.length, 1);
  assert.deepEqual(w.nudges[0].options, { deliverAs: "steer", triggerTurn: true });
  assert.match(w.nudges[0].message.content, new RegExp(PARENT));
  assert.deepEqual(w.notices(), []);
  assert.equal(w.stalledAt(), undefined);
  await w.settle();
  await w.settle();
  assert.equal(w.nudges.length, 1);
  assert.equal(w.notices().length, 1);
  assert.match(w.notices()[0], /not written by the model.*stopped twice/);
  assert.equal(typeof w.stalledAt(), "number");
  await w.send(PARENT);
  assert.equal(w.stalledAt(), undefined);
  await w.settle();
  assert.equal(w.nudges.length, 1);
}));

test("a report before the first stop means no reminder; a message to someone else does not count", () => worker(async (w) => {
  await w.send("s-cccccccccccc");
  await w.settle();
  assert.equal(w.nudges.length, 1);
  await w.send(PARENT);
  await w.settle();
  assert.equal(w.nudges.length, 1);
  assert.deepEqual(w.notices(), ["report"]);
}));

test("a run the user stopped changes nothing; a failed run tells the parent why at once", () => worker(async (w) => {
  await w.settle(true);
  assert.equal(w.nudges.length, 0);
  w.entries.push({ type: "message", message: { role: "assistant", stopReason: "error", errorMessage: "529 overloaded\nstack" } });
  await w.settle();
  assert.equal(w.nudges.length, 0);
  assert.match(w.notices()[0], /run failed.*529 overloaded The work/);
}));

test("a one-shot run skips the reminder, since its process exits", () => worker(async (w) => {
  await w.settle();
  assert.equal(w.nudges.length, 0);
  assert.match(w.notices()[0], /one-shot run ended without a report/);
}, { mode: "print" }));

test("the state survives a resume", () => worker(async (w) => {
  await w.settle();
  await w.stop();
  await w.start();
  await w.settle();
  assert.equal(w.nudges.length, 1, "no second reminder");
  const at = w.stalledAt();
  assert.equal(typeof at, "number");
  await w.stop();
  await w.start();
  assert.equal(w.stalledAt(), at);
}));

test("a bound session that was not asked for a report is left alone", () => worker(async (w) => {
  await w.settle();
  await w.settle();
  assert.equal(w.nudges.length, 0);
  assert.deepEqual(w.notices(), []);
}, { expect: false }));

test("settled states stay settled", () => {
  for (const state of [undefined, "reported", "stalled"] as const)
    assert.deepEqual(onSettled(state, { aborted: false, failed: true, oneShot: true }), { state, action: "none" });
});
