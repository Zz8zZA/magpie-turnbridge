import assert from "node:assert/strict";
import test from "node:test";
import { onProvider } from "../turn-fold.middleware.mjs";
import { countRuns } from "../src/count.mjs";
import { validateChat } from "../src/validate.mjs";
import { chatHistory, context, options } from "./helpers.mjs";

function body(messages, extra) {
  return Object.assign({ model: "chat-model", messages, stream: false }, extra || {});
}

test("folds a 100-run Chat Completions conversation", () => {
  const messages = chatHistory(100);
  const original = body(messages);
  const out = onProvider(original, context("chat", { options: options({}) }));

  assert.ok(out);
  assert.equal(original.messages.length, messages.length);
  assert.ok(countRuns("chat", out.messages) < 100);
  assert.ok(countRuns("chat", out.messages) <= 85);
  assert.equal(validateChat(out.messages), true);

  assert.equal(out.messages[0].role, "system");
  assert.equal(out.messages[0].content, "system prompt");
  assert.equal(out.messages[1].role, "user");
  assert.match(String(out.messages[2].content), /^<magpie-turn-fold /);
  assert.equal(out.messages[out.messages.length - 1].content, "Continue the task");
});

test("transcript mode keeps tool arguments and outputs verbatim", () => {
  const messages = chatHistory(100);
  const out = onProvider(body(messages), context("chat", {
    options: options({ foldMode: "transcript" }),
  }));
  assert.ok(out);
  const text = String(out.messages[2].content);
  assert.match(text, /<conversation-transcript>/);
  assert.match(text, /step 0/);
  assert.match(text, /echo 0/);
  assert.match(text, /ok 0/);
  assert.doesNotMatch(text, /epoch=/);
});

test("handoff mode keeps only the recent turns", () => {
  const out = onProvider(body(chatHistory(100)), context("chat", {
    options: options({ foldMode: "handoff", handoffKeepRuns: 9 }),
  }));
  assert.ok(out);
  assert.ok(countRuns("chat", out.messages) <= 9);
});

test("system and developer messages inside the folded range are preserved", () => {
  const messages = chatHistory(100);
  messages.splice(5, 0, { role: "developer", content: "MIDDLE DEVELOPER RULE" });
  const out = onProvider(body(messages), context("chat", { options: options({}) }));
  assert.ok(out);
  const found = out.messages.some((message) => message.role === "developer" &&
    message.content === "MIDDLE DEVELOPER RULE");
  assert.equal(found, true);
});

test("consecutive user messages at the fold junction are merged", () => {
  const messages = [{ role: "system", content: "sys" }, { role: "user", content: "task" }];
  for (let i = 0; i < 100; i++) {
    messages.push({ role: "assistant", content: "step " + i });
    messages.push({ role: "user", content: "continue " + i });
  }
  const out = onProvider(body(messages), context("chat", { options: options({}) }));
  assert.ok(out);
  // Chat Completions allows the initial user message and the folded user
  // message to sit next to each other; only later duplicates are merged.
  let pairs = 0;
  for (let i = 1; i < out.messages.length; i++) {
    if (out.messages[i - 1].role === "user" && out.messages[i].role === "user") pairs++;
  }
  assert.ok(pairs <= 1, "unexpected consecutive user messages: " + pairs);
  assert.ok(countRuns("chat", out.messages) <= 85);
});

test("non-target provider and compaction requests pass through", () => {
  const unrelated = context("chat", {
    options: options({ providers: ["target-only"], origins: [] }),
    provider: { id: "other", origin: "https://other.example" },
  });
  assert.equal(onProvider(body(chatHistory(100)), unrelated), undefined);

  const compaction = body(chatHistory(100), {
    metadata: { "x-codex-turn-metadata": { request_kind: "compaction" } },
  });
  assert.equal(onProvider(compaction, context("chat", { options: options({}) })), undefined);
});