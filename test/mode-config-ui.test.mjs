import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const html = await readFile(new URL("../page/settings.html", import.meta.url), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const clone = (value) => JSON.parse(JSON.stringify(value));

function element(tag = "div") {
  let text = "";
  const node = {
    tag, children: [], dataset: {}, listeners: {}, value: "", checked: false, disabled: false, hidden: false,
    classList: { toggle() {} },
    appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
    setAttribute(name, value) { this[name] = String(value); },
    addEventListener(event, listener) { this.listeners[event] = listener; },
    async emit(event, value) {
      if (value !== undefined) {
        if (typeof value === "boolean") this.checked = value;
        else this.value = String(value);
      }
      return this.listeners[event]?.({ target: this });
    },
  };
  Object.defineProperty(node, "textContent", {
    get() { return text; },
    set(value) { text = String(value); this.children = []; },
  });
  return node;
}
function descendants(node) { return node.children.flatMap((child) => [child, ...descendants(child)]); }
async function settle() { for (let i = 0; i < 20; i++) await Promise.resolve(); }
async function harness(config = {}, { providers = [], providersFail = false } = {}) {
  const nodes = {};
  for (const match of html.matchAll(/id="([^"]+)"/g)) nodes[match[1]] = element();
  let saved = clone(config); const posts = [];
  const context = {
    URL, Date, console, location: { href: "http://127.0.0.1:3479/settings" }, __TURN_FOLD_TOKEN__: "ui-token",
    setTimeout(fn, ms) { if (ms !== 5000) queueMicrotask(fn); return 1; },
    document: { getElementById: (id) => nodes[id] || Object.values(nodes).flatMap((node) => [node, ...descendants(node)]).find((child) => child.id === id), createElement: element, documentElement: { dataset: {} } },
    async fetch(url, options = {}) {
      if (url.startsWith("providers.json")) {
        if (providersFail) throw new Error("provider list missing");
        return { ok: true, json: async () => ({ providers }) };
      }
      if (options.method === "POST") {
        const payload = JSON.parse(options.body); posts.push({ payload, headers: options.headers }); saved = clone(payload);
        return { ok: true, json: async () => ({ config: saved }) };
      }
      return { ok: true, json: async () => ({ config: clone(saved) }) };
    },
  };
  context.window = context;
  vm.runInNewContext(script, context);
  await settle();
  descendants(nodes["mode-cards"]).forEach((node) => { if (node.id) nodes[node.id] = node; });
  return { nodes, posts, save: () => nodes["save-btn"].emit("click") };
}
function chips(h, id) { return h.nodes[`model-chips-${id}`].children; }
function providerChips(h, id) { return h.nodes[`provider-chips-${id}`].children; }

const modeConfigs = {
  digest: { enabled: true, matchAll: false, providers: ["alpha"], origins: [], models: ["A"], maxRuns: 82, keepRecentRuns: 27 },
  transcript: { enabled: false, matchAll: true, providers: [], origins: ["*.example.com"], models: ["Manual"], maxRuns: 91, keepRecentRuns: 25 },
  handoff: { enabled: true, matchAll: false, providers: ["beta"], origins: [], models: [], maxRuns: 88, handoffKeepRuns: 14 },
  warn: { enabled: true, matchAll: false, providers: [], origins: [], models: [], maxRuns: 77 },
};

test("four fixed mode cards edit and round-trip independent scopes and thresholds", async () => {
  const h = await harness({ enabled: false, modeConfigs, recordPort: 3500, maxDigestChars: 12000, skipCompactionRequests: false,
    compactionPromptPrefixes: ["custom"], recordRetentionDays: 9 }, { providers: [
    { id: "alpha", name: "Alpha", models: ["A", "A2"] }, { id: "beta", name: "Beta", models: ["B"] }, { id: "other", models: ["O"] },
  ] });
  assert.deepEqual(h.nodes["mode-cards"].children.map((n) => n.id), ["mode-digest", "mode-transcript", "mode-handoff", "mode-warn"]);
  assert.deepEqual(chips(h, "digest").map((n) => n.textContent), ["A", "A2"], "suggestions are restricted to selected providers");
  assert.deepEqual(chips(h, "handoff").map((n) => n.textContent), ["B"]);
  assert.deepEqual(chips(h, "transcript").map((n) => n.textContent), [], "matchAll has no provider/model suggestions");
  await h.nodes["enabled-warn"].emit("change", false);
  await h.nodes["providers-digest"].emit("input", "alpha, manual-provider");
  await h.nodes["origins-transcript"].emit("input", "api.example.com\n*.other.test");
  await h.nodes["models-warn"].emit("input", "Manual-Model\nCaseSensitive");
  await h.nodes["max-runs-digest"].emit("input", 100);
  await h.nodes["keep-recent-digest"].emit("input", 31);
  await h.nodes["max-runs-warn"].emit("input", 65);
  await h.save();
  const payload = h.posts[0].payload;
  assert.equal(payload.enabled, false);
  assert.deepEqual(payload.modeConfigs.digest.providers, ["alpha", "manual-provider"]);
  assert.deepEqual(payload.modeConfigs.transcript.origins, ["api.example.com", "*.other.test"]);
  assert.deepEqual(payload.modeConfigs.warn.models, ["Manual-Model", "CaseSensitive"]);
  assert.equal(payload.modeConfigs.warn.enabled, false);
  assert.equal(payload.modeConfigs.digest.maxRuns, 100);
  assert.equal(payload.modeConfigs.digest.keepRecentRuns, 31);
  assert.equal(payload.modeConfigs.transcript.keepRecentRuns, 25);
  assert.equal(payload.modeConfigs.handoff.handoffKeepRuns, 14);
  assert.equal(payload.modeConfigs.warn.maxRuns, 65);
  assert.equal(payload.modeConfigs.warn.keepRecentRuns, undefined);
  assert.equal(payload.recordPort, 3500);
  assert.equal(payload.skipCompactionRequests, false);
  assert.deepEqual(payload.compactionPromptPrefixes, ["custom"]);
  assert.equal(payload.recordRetentionDays, 9);
  assert.equal(payload.foldMode, undefined);
  assert.equal(payload.rules, undefined);
  assert.equal(payload.providers, undefined);
  assert.equal(h.posts[0].headers["x-turn-fold-token"], "ui-token");
});

test("mode switches replace checkboxes and collapse disabled strategy settings", async () => {
  const h = await harness({ modeConfigs });
  for (const id of ["digest", "transcript", "handoff", "warn"]) {
    assert.equal(h.nodes[`enabled-${id}`].type, "checkbox", "switch remains keyboard-accessible checkbox input");
    assert.equal(h.nodes[`mode-body-${id}`].hidden, !modeConfigs[id].enabled);
    assert.match(h.nodes[`mode-status-${id}`].textContent, modeConfigs[id].enabled ? /已启用/ : /已关闭/);
  }
  await h.nodes["enabled-transcript"].emit("change", true);
  assert.equal(h.nodes["mode-body-transcript"].hidden, false, "turning a strategy on expands its settings");
  assert.match(h.nodes["mode-status-transcript"].textContent, /已启用/);
  await h.nodes["enabled-transcript"].emit("change", false);
  assert.equal(h.nodes["mode-body-transcript"].hidden, true, "turning it off collapses settings without discarding its draft");
  assert.match(html, /class="switch-control global-switch"/);
  assert.match(html, /\.switch-track/);
});

test("provider and model entry works without provider endpoint and matchAll suppresses suggestions", async () => {
  const h = await harness({}, { providersFail: true });
  assert.deepEqual(providerChips(h, "digest"), []);
  await h.nodes["providers-digest"].emit("input", "manual-provider");
  await h.nodes["models-digest"].emit("input", "manual-model\n*");
  await h.nodes["match-all-digest"].emit("change", true);
  assert.equal(h.nodes["providers-digest"].disabled, true);
  assert.equal(h.nodes["origins-digest"].disabled, true);
  await h.save();
  assert.deepEqual(h.posts[0].payload.modeConfigs.digest.providers, ["manual-provider"]);
  assert.deepEqual(h.posts[0].payload.modeConfigs.digest.models, ["manual-model", "*"]);
  assert.equal(h.posts[0].payload.modeConfigs.digest.matchAll, true);
});

test("unmigrated configs render UI defaults; config host handles legacy migration", async () => {
  for (const config of [
    { foldMode: "handoff", providers: ["old"], rules: null, maxRuns: 45 },
    { rules: [{ foldMode: "warn", providers: ["prior"] }], enabled: true },
  ]) {
    const h = await harness(config);
    assert.equal(h.nodes["max-runs-digest"].value, 85);
    assert.equal(h.nodes["max-runs-transcript"].value, 85);
    assert.equal(h.nodes["max-runs-handoff"].value, 85);
    assert.equal(h.nodes["max-runs-warn"].value, 85);
    await h.save();
    const saved = h.posts[0].payload;
    assert.deepEqual(Object.keys(saved.modeConfigs), ["digest", "transcript", "handoff", "warn"]);
    assert.deepEqual(saved.modeConfigs.digest.providers, ["example-relay"]);
    assert.equal(saved.modeConfigs.digest.enabled, true);
    assert.equal(saved.rules, undefined);
    assert.equal(saved.foldMode, undefined);
  }
});

test("settings do not expose legacy strategy or rule management controls", () => {
  for (const oldId of ["rules-mode", "rules-panel", "rules-list", "add-rule", "legacy-scope", "match-all", "providers-input", "max-runs"]) assert.doesNotMatch(html, new RegExp(`id="${oldId}"`));
  assert.doesNotMatch(script, /innerHTML|https?:\/\//);
});
