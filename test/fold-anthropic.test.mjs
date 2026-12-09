import assert from "node:assert/strict";
import test from "node:test";
import { onProvider } from "../turn-fold.middleware.mjs";
import { countRuns, hasAnthropicToolResult } from "../src/count.mjs";
import { validateAnthropic } from "../src/validate.mjs";
import { anthropicHistory, context, options } from "./helpers.mjs";

function body(messages, extra) {
  return Object.assign({
    model: "claude-model",
    system: "top-level system prompt",
    messages,
    stream: false,
  }, extra || {});
}

function assertAlternating(messages) {
  let last = "";
  for (const message of messages) {
    if (!message || (message.role !== "user" && message.role !== "assistant")) continue;
    assert.notEqual(message.role, last, "user/assistant messages must alternate");
    last = message.role;
  }
}

test("folds a 100-run Anthropic conversation and preserves alternation", () => {
  const messages = anthropicHistory(100);
  const original = body(messages);
  const out = onProvider(original, context("anthropic", { options: options({}) }));

  assert.ok(out);
  assert.equal(original.messages.length, messages.length);
  assert.equal(out.system, "top-level system prompt");
  assert.ok(countRuns("anthropic", out.messages) < 100);
  assert.ok(countRuns("anthropic", out.messages) <= 85);
  assert.equal(validateAnthropic(out.messages), true);
  assertAlternating(out.messages);

  // The folded text is appended to the initial user message, keeping the
  // strict Anthropic alternation.
  assert.equal(out.messages[0].role, "user");
  assert.match(out.messages[0].content[0].text, /^Initial task$/);
  assert.match(out.messages[0].content[1].text, /^<magpie-turn-fold /);
  assert.equal(out.messages[1].role, "assistant");
  assert.equal(out.messages[1].content[0].type, "thinking");
});

test("transcript mode keeps tool_use / tool_result and thinking text", () => {
  const out = onProvider(body(anthropicHistory(100)), context("anthropic", {
    options: options({ foldMode: "transcript" }),
  }));
  assert.ok(out);
  const text = out.messages[0].content[1].text;
  assert.match(text, /<conversation-transcript>/);
  assert.match(text, /step 0/);
  assert.match(text, /Bash/);
  assert.match(text, /echo 0/);
  assert.match(text, /ok 0/);
  assert.match(text, /thinking 0/);
});

test("handoff mode keeps only the recent turns", () => {
  const out = onProvider(body(anthropicHistory(100)), context("anthropic", {
    options: options({ foldMode: "handoff", handoffKeepRuns: 8 }),
  }));
  assert.ok(out);
  assert.ok(countRuns("anthropic", out.messages) <= 8);
  assertAlternating(out.messages);
});

test("DSH in-history system messages are preserved", () => {
  const messages = anthropicHistory(100);
  // Insert a DSH-style system update after the tool result of turn 2.
  const insertAt = 1 + 2 * 3; // initial user + 2 complete turns (assistant + user)
  messages.splice(insertAt, 0, {
    role: "system",
    content: [{ type: "tool_addition", tools: [{ name: "Bash" }] }],
  });
  const out = onProvider(body(messages), context("anthropic", { options: options({}) }));
  assert.ok(out);
  const found = out.messages.some((message) => message.role === "system" &&
    Array.isArray(message.content) &&
    message.content.some((block) => block && block.type === "tool_addition"));
  assert.equal(found, true);
  assert.equal(validateAnthropic(out.messages), true);
});

test("cache_control on kept blocks is preserved and not invented", () => {
  const messages = anthropicHistory(100);
  // Put a cache breakpoint on the first kept assistant message (turn 55).
  const kept = messages[1 + 55 * 2];
  kept.content[1].cache_control = { type: "ephemeral" };

  const out = onProvider(body(messages), context("anthropic", { options: options({}) }));
  assert.ok(out);
  const found = out.messages.some((message) => message.role === "assistant" &&
    Array.isArray(message.content) &&
    message.content.some((block) => block && block.cache_control && block.cache_control.type === "ephemeral"));
  assert.equal(found, true);
});

test("non-target provider and compaction requests pass through", () => {
  const unrelated = context("anthropic", {
    options: options({ providers: ["target-only"], origins: [] }),
    provider: { id: "other", origin: "https://other.example" },
  });
  assert.equal(onProvider(body(anthropicHistory(100)), unrelated), undefined);

  const compaction = body(anthropicHistory(100), {
    metadata: { request_kind: "compaction" },
  });
  assert.equal(onProvider(compaction, context("anthropic", { options: options({}) })), undefined);
});