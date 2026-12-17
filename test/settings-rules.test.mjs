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
function field(card, name) {
  const node = descendants(card).find((child) => child.dataset.field === name);
  assert.ok(node, `missing rule field ${name}`);
  return node;
}
function action(card, name) {
  const node = descendants(card).find((child) => child.dataset.action === name);
  assert.ok(node, `missing rule action ${name}`);
  return node;
}
async function settle() { for (let i = 0; i < 20; i++) await Promise.resolve(); }
const rule = (name = "first", overrides = {}) => ({ name, enabled: true, foldMode: "digest", matchAll: false, providers: ["p"], origins: [], models: [], ...overrides });

async function harness(config = {}, { providers = [], providersFail = false, post, get } = {}) {
  const nodes = {};
  for (const match of html.matchAll(/id="([^"]+)"/g)) nodes[match[1]] = element();
  const radios = ["digest", "transcript", "handoff", "warn"].map((value) => Object.assign(element("input"), { value }));
  const posts = []; let saved = clone(config); let gets = 0;
  const context = {
    URL, Date, console,
    location: { href: "http://127.0.0.1:3479/settings?theme=dark" },
    __TURN_FOLD_TOKEN__: "fixture-token",
    setTimeout(fn, ms) { if (ms !== 5000) queueMicrotask(fn); return 1; },
    document: {
      getElementById: (id) => nodes[id], createElement: element, documentElement: { dataset: {} },
      querySelector: () => radios.find((radio) => radio.checked),
      querySelectorAll: (selector) => selector === 'input[name="mode"]' ? radios : [],
    },
    async fetch(url, options = {}) {
      if (url.startsWith("providers.json")) {
        if (providersFail) throw new Error("providers unavailable");
        return { ok: true, json: async () => ({ providers }) };
      }
      if (options.method === "POST") {
        const payload = JSON.parse(options.body); posts.push({ payload, headers: options.headers });
        if (post) return post(payload, posts.length);
        saved = clone(payload);
        return { ok: true, json: async () => ({ config: saved }) };
      }
      gets++;
      return { ok: true, json: async () => ({ config: get ? get(gets, saved) : clone(saved) }) };
    },
  };
  context.window = context;
  vm.runInNewContext(script, context);
  await settle();
  return {
    nodes, posts, radios, context,
    cards: () => nodes["rules-list"].children,
    save: () => nodes["save-btn"].emit("click"),
    reload: (cfg) => { saved = clone(cfg); return nodes["reload-btn"].emit("click"); },
  };
}

test("legacy null/absent rules round-trip and migrate current scope/mode once", async () => {
  for (const extra of [{}, { rules: null }]) {
    const h = await harness({ foldMode: "transcript", providers: ["legacy"], origins: ["old.example"], matchAll: false,
      skipCompactionRequests: false, compactionPromptPrefixes: ["custom"], ...extra });
    assert.equal(h.nodes["rules-mode"].value, "legacy");
    assert.equal(h.nodes.modes.hidden, false);
    await h.save();
    assert.equal(h.posts.at(-1).payload.rules, null);
    assert.equal(h.posts.at(-1).payload.foldMode, "transcript");
    assert.equal(h.posts.at(-1).payload.skipCompactionRequests, false);
    assert.deepEqual(h.posts.at(-1).payload.compactionPromptPrefixes, ["custom"]);
    await h.nodes["providers-input"].emit("input", "manual, Other");
    await h.nodes["origins-input"].emit("input", "*.example.com\nhttps://api.example.test");
    await h.nodes["rules-mode"].emit("change", "rules");
    assert.equal(h.nodes.modes.hidden, true);
    assert.equal(h.nodes["legacy-scope"].hidden, true);
    assert.equal(h.nodes["rules-panel"].hidden, false);
    assert.equal(h.cards().length, 1);
    await h.save();
    const migrated = h.posts.at(-1).payload;
    assert.deepEqual(migrated.rules, [rule("旧版策略", { foldMode: "transcript", providers: ["manual", "Other"], origins: ["*.example.com", "https://api.example.test"] })]);
    assert.deepEqual(migrated.providers, ["manual", "Other"]);
    assert.equal(migrated.foldMode, "transcript");
    await h.nodes["rules-mode"].emit("change", "legacy");
    await h.nodes["rules-mode"].emit("change", "rules");
    assert.equal(h.cards().length, 1, "switching back must not duplicate migration");
    await h.nodes["rules-mode"].emit("change", "legacy");
    await h.save();
    assert.equal(h.posts.at(-1).payload.rules, null);
    assert.deepEqual(h.posts.at(-1).payload.providers, migrated.providers);
  }
});

test("migration preserves explicit all-channel scope and current global toggle", async () => {
  const h = await harness({ foldMode: "handoff", matchAll: true, enabled: false });
  await h.nodes["rules-mode"].emit("change", "rules");
  await h.save();
  assert.equal(h.posts.at(-1).payload.rules[0].matchAll, true);
  assert.equal(h.posts.at(-1).payload.rules[0].foldMode, "handoff");
  assert.equal(h.posts.at(-1).payload.enabled, false);
  assert.equal(h.nodes["keep-handoff-wrap"].hidden, false);
  await h.nodes["max-runs"].emit("input", 150);
  assert.equal(h.nodes["keep-recent"].max, 145);
  assert.equal(h.nodes["handoff-keep"].max, 145);
});

test("explicit empty rules are not legacy and deleting the last rule stays pass-through", async () => {
  const h = await harness({ rules: [], foldMode: "warn", matchAll: true, providers: ["legacy"] });
  assert.equal(h.nodes["rules-mode"].value, "rules");
  assert.equal(h.cards().length, 0);
  assert.equal(h.nodes["rules-empty"].hidden, false);
  await h.save();
  assert.deepEqual(h.posts.at(-1).payload.rules, []);
  assert.equal(h.posts.at(-1).payload.foldMode, "warn");
  await h.nodes["rules-mode"].emit("change", "legacy");
  await h.nodes["rules-mode"].emit("change", "rules");
  assert.equal(h.cards().length, 0, "do not migrate an intentional empty array");
  await h.nodes["add-rule"].emit("click");
  assert.equal(h.cards().length, 1);
  assert.equal(field(h.cards()[0], "matchAll").checked, false, "new rule must not silently match every channel");
  await action(h.cards()[0], "delete").emit("click");
  await h.save();
  assert.deepEqual(h.posts.at(-1).payload.rules, []);
});

test("add, rename, enable, mode, delete and up/down keep ordered rule values", async () => {
  const h = await harness({ rules: [rule("a"), rule("b", { foldMode: "warn" })] });
  assert.equal(action(h.cards()[0], "up").disabled, true);
  assert.equal(action(h.cards()[1], "down").disabled, true);
  await field(h.cards()[0], "name").emit("input", "renamed");
  await field(h.cards()[0], "models").emit("input", "ExactCase\nexactcase");
  await field(h.cards()[0], "enabled").emit("change", false);
  await h.nodes["add-rule"].emit("click");
  await field(h.cards()[2], "foldMode").emit("change", "handoff");
  assert.equal(h.nodes["keep-handoff-wrap"].hidden, false);
  assert.equal(h.nodes["rotate-cache-key"].disabled, false);
  await action(h.cards()[2], "up").emit("click");
  await action(h.cards()[0], "down").emit("click");
  await action(h.cards()[2], "delete").emit("click");
  await h.save();
  const saved = h.posts.at(-1).payload;
  assert.deepEqual(saved.rules.map((r) => r.name), ["规则 3", "renamed"]);
  assert.equal(saved.rules[0].foldMode, "handoff");
  assert.equal(saved.rules[1].enabled, false);
  assert.deepEqual(saved.rules[1].models, ["ExactCase", "exactcase"]);
  assert.deepEqual(Object.keys(saved.rules[0]).sort(), ["enabled", "foldMode", "matchAll", "models", "name", "origins", "providers"]);
  await field(h.cards()[0], "enabled").emit("change", false);
  assert.equal(h.nodes["keep-handoff-wrap"].hidden, true);
  assert.equal(h.nodes["rotate-cache-key"].disabled, true);
});

test("multi-rule fill/collect preserves modes, scopes, case-sensitive models and shared caps", async () => {
  const rules = [rule("one", { models: ["CaseModel", "casemodel"], origins: ["*.example.com"] }),
    rule("two", { enabled: false, matchAll: true, foldMode: "handoff", models: ["*"] })];
  const h = await harness({ rules, foldMode: "warn", providers: ["old"], origins: ["old.example"], maxRuns: 90,
    keepRecentRuns: 25, handoffKeepRuns: 14, maxTranscriptChars: 5000, maxTranscriptToolOutput: 80, maxTranscriptToolArgs: 120,
    maxDigestChars: 12000, rotateCacheKeyOnHandoff: false, transcriptTruncate: "tail", enabled: false });
  await h.save();
  const payload = h.posts.at(-1).payload;
  assert.deepEqual(payload.rules, rules);
  assert.equal(payload.maxRuns, 90);
  assert.equal(payload.keepRecentRuns, 25);
  assert.equal(payload.handoffKeepRuns, 14);
  assert.equal(payload.maxTranscriptChars, 5000);
  assert.equal(payload.maxTranscriptToolOutput, 80);
  assert.equal(payload.maxTranscriptToolArgs, 120);
  assert.equal(payload.maxDigestChars, 12000);
  assert.equal(payload.transcriptTruncate, "tail");
  assert.equal(payload.rotateCacheKeyOnHandoff, false);
  assert.equal(payload.enabled, false);
  assert.equal(payload.foldMode, "warn");
  assert.deepEqual(payload.providers, ["old"]);
  await h.reload(payload);
  await h.save();
  assert.deepEqual(h.posts.at(-1).payload, payload);
});

test("provider/model suggestions use safe text and manual models survive missing suggestions", async () => {
  const h = await harness({ rules: [rule()] }, { providers: [
    { id: "p", name: "<img onerror=alert(1)>", origin: "https://local.example", models: ["M", "m", "M"] },
    { id: "q", name: "Other", models: ["Q"] },
  ] });
  let card = h.cards()[0];
  assert.equal(field(card, "provider-chips").children[0].textContent, "<img onerror=alert(1)> (p)");
  assert.deepEqual(field(card, "model-chips").children.map((n) => n.textContent), ["M", "m", "Q"]);
  await field(card, "model-chips").children[0].emit("click");
  await field(card, "model-chips").children[1].emit("click");
  await field(card, "provider-chips").children[1].emit("click");
  await field(card, "models").emit("input", "M, m\nManual-ID, model*\n*");
  await field(card, "providers").emit("input", "p, missing-provider");
  await field(card, "origins").emit("input", "*.manual.example");
  await field(card, "matchAll").emit("change", true);
  assert.equal(field(card, "providers").disabled, true);
  assert.equal(field(card, "models").disabled, false);
  await h.save();
  assert.deepEqual(h.posts.at(-1).payload.rules[0].models, ["M", "m", "Manual-ID", "model*", "*"]);
  assert.deepEqual(h.posts.at(-1).payload.rules[0].providers, ["p", "missing-provider"]);
  assert.deepEqual(h.posts.at(-1).payload.rules[0].origins, ["*.manual.example"]);
  card = h.cards()[0];
  await field(card, "models").emit("input", "");
  await h.save();
  assert.deepEqual(h.posts.at(-1).payload.rules[0].models, []);
  const unavailable = await harness({ rules: [rule()] }, { providersFail: true });
  await field(unavailable.cards()[0], "models").emit("input", "NoSuggestion\nUPSTREAM-ID");
  await field(unavailable.cards()[0], "providers").emit("input", "Manual-Provider");
  await unavailable.save();
  assert.deepEqual(unavailable.posts.at(-1).payload.rules[0].models, ["NoSuggestion", "UPSTREAM-ID"]);
  assert.deepEqual(unavailable.posts.at(-1).payload.rules[0].providers, ["Manual-Provider"]);
});

test("rule-only edits are not falsely confirmed after a failed POST", async () => {
  let baseline;
  const h = await harness({ rules: [rule()] }, {
    post(payload, count) {
      if (count === 1) { baseline = clone(payload); return { ok: true, json: async () => ({ config: baseline }) }; }
      throw new Error("network disconnected");
    },
    get(count, saved) { return baseline || saved; },
  });
  await h.save();
  await field(h.cards()[0], "name").emit("input", "only rule changed");
  await h.save();
  assert.equal(h.posts.length, 3, "an unchanged host config must cause a retry, not success");
  assert.match(h.nodes.toast.textContent, /保存失败/);
  assert.equal(field(h.cards()[0], "name").value, "only rule changed", "failed save preserves the draft");
  assert.equal(h.nodes["save-btn"].disabled, false);
  assert.equal(h.posts.at(-1).headers["x-turn-fold-token"], "fixture-token");
});

test("a dropped POST confirms all submitted fields, ignores server extras and object key order", async () => {
  let applied;
  const h = await harness({ rules: [rule()] }, {
    post(payload) {
      applied = { ...clone(payload), serverOnly: true, rules: payload.rules.map((r) => Object.fromEntries(Object.entries(r).reverse())) };
      throw new Error("host restarted");
    },
    get(count, saved) { return applied || saved; },
  });
  await field(h.cards()[0], "models").emit("input", "NewModel");
  await h.save();
  assert.equal(h.posts.length, 1);
  assert.match(h.nodes.toast.textContent, /已保存（插件重载完成）/);
});

test("confirmation checks every submitted field rather than just modes and thresholds", async () => {
  const probe = script.replace("  load();\n  loadProviders();", "  window.testAPI = { collect: collect, submittedApplied: submittedApplied };\n  load();\n  loadProviders();");
  const h = await harness({ rules: [rule()] });
  vm.runInNewContext(probe, h.context);
  await settle();
  const { collect, submittedApplied } = h.context.testAPI;
  const payload = clone(collect());
  assert.equal(submittedApplied({ ...payload, extra: 1 }, payload), true);
  for (const key of Object.keys(payload)) {
    const stale = clone(payload);
    delete stale[key];
    assert.equal(submittedApplied(stale, payload), false, `${key} must be checked`);
  }
  const legacy = { ...payload, rules: null };
  const absent = { ...legacy }; delete absent.rules;
  assert.equal(submittedApplied(absent, legacy), true, "absent rules and null both mean legacy");
  assert.equal(submittedApplied({ ...legacy, rules: [] }, legacy), false);
});

test("UI documents exact AND matching, no fallback, warn limits and non-lossless transcript", () => {
  for (const phrase of ["第一条启用且匹配", "不回退到旧版", "AND 模型条件", "区分大小写", "不支持模型 glob", "不改变路由", "routing-before", "fallback", "保守直通", "body.model", "全局共享"]) assert.ok(html.includes(phrase), phrase);
  assert.doesNotMatch(html, /无损/);
  assert.doesNotMatch(script, /innerHTML|https?:\/\//, "settings only fetch same-origin local endpoints");
});
