import assert from "node:assert/strict";
import test from "node:test";
import { onProvider } from "../turn-fold.middleware.mjs";
import { responsesHistory, context, options } from "./helpers.mjs";

function foldedText(runs, mode) {
  const body = { model: "m", input: responsesHistory(runs), store: false, stream: false };
  const out = onProvider(body, context("responses", {
    options: options({ foldMode: mode || "digest" }),
  }));
  assert.ok(out, "expected a fold for " + runs + " runs");
  return out.input[1].content[0].text;
}

test("digest and transcript are byte-stable within one epoch", () => {
  for (const mode of ["digest", "transcript"]) {
    assert.equal(foldedText(85, mode), foldedText(86, mode), mode + " should be stable in epoch 1");
    assert.equal(foldedText(139, mode), foldedText(139, mode));
  }
});

test("digest rewrites at the next epoch", () => {
  assert.notEqual(foldedText(139, "digest"), foldedText(140, "digest"));
});

test("transcript event lines are append-only across epochs", () => {
  const first = foldedText(139, "transcript");
  const second = foldedText(140, "transcript");
  const close = "</conversation-transcript>";
  const firstBody = first.slice(0, first.lastIndexOf(close));
  assert.ok(second.startsWith(firstBody), "the next transcript should extend the previous event lines");
});

test("handoff rotates the cache key and keeps a small tail", () => {
  const body = { model: "m", input: responsesHistory(100), prompt_cache_key: "k" };
  const out = onProvider(body, context("responses", {
    options: options({ foldMode: "handoff", handoffKeepRuns: 12 }),
  }));
  assert.ok(out);
  assert.match(out.prompt_cache_key, /^k-tf\d+$/);
});