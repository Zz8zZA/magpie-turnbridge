import assert from "node:assert/strict";
import test from "node:test";
import { buildDigest, DIGEST_PROFILE } from "../src/fold/digest.mjs";

const meta = { mode: "digest", epoch: 1, cutTurns: 10 };

function digest(events, maxDigestChars) {
  return buildDigest(events, meta, { maxDigestChars }, DIGEST_PROFILE);
}

test("digest keeps the continuation block when the middle exceeds the budget", () => {
  const events = [];
  for (let i = 0; i < 40; i++) {
    events.push({ kind: "user", text: "instruction " + i + " " + "x".repeat(400) });
  }
  for (let i = 0; i < 30; i++) {
    events.push({ kind: "tool_call", name: "read_file", id: "c" + i, args: { path: "src/file" + i + ".js" } });
  }
  const text = digest(events, 2000);
  assert.ok(text.length <= 2000, "respects maxDigestChars");
  assert.match(text, /^<magpie-turn-fold /);
  assert.match(text, /## 续跑要求/);
  assert.match(text, /本栏因总长上限已截断/);
  assert.ok(text.endsWith("</magpie-turn-fold>"), "keeps the closing tag");
  // Low-priority tool logs give way to the user-instruction section.
  assert.doesNotMatch(text, /关键工具调用记录/);
});

test("digest drops low-priority sections before the continuation block", () => {
  const events = [{ kind: "user", text: "short goal" }];
  for (let i = 0; i < 30; i++) {
    events.push({ kind: "tool_call", name: "read_file", id: "c" + i, args: { path: "src/file" + i + ".js" } });
  }
  const full = digest(events, 18000);
  assert.match(full, /关键工具调用记录/);
  assert.match(full, /## 续跑要求/);

  const limited = digest(events, 2000);
  assert.ok(limited.length <= 2000);
  assert.match(limited, /## 续跑要求/);
  assert.ok(limited.endsWith("</magpie-turn-fold>"));
});

test("digest no longer claims every user instruction is kept", () => {
  const text = digest([{ kind: "user", text: "keep this" }], 18000);
  assert.match(text, /单条最多 \d+ 字/);
  assert.doesNotMatch(text, /全部保留/);
});
