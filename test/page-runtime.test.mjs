import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import test from "node:test";
import { renderRecordsPage } from "../src/records-page.mjs";

function element(tag = "div") {
  let text = "";
  const node = {
    tag, hidden: false, disabled: false, checked: false, value: "", children: [], style: {}, dataset: {}, listeners: {},
    classList: { toggle() {} },
    appendChild(child) { this.children.push(child); child.parentNode = this; },
    removeChild(child) { this.children = this.children.filter((c) => c !== child); child.parentNode = null; },
    addEventListener(event, fn) { this.listeners[event] = fn; },
    async emit(event, value) { if (value !== undefined) this.value = String(value); return this.listeners[event]?.({ target: this }); },
    after(child) { this.sibling = child; },
  };
  Object.defineProperty(node, "textContent", {
    get() { return text; },
    set(value) { text = String(value); this.children = []; },
  });
  return node;
}
function textOf(node) { return [node.textContent, ...node.children.map(textOf)].join(" "); }
function environment(html) {
  const nodes = {};
  for (const match of html.matchAll(/id="([^"]+)"/g)) nodes[match[1]] = element();
  const timers = new Map(); let sequence = 0;
  const context = {
    console, Date, URL, AbortController,
    setTimeout(fn, ms) { const id = ++sequence; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    document: {
      getElementById: (id) => nodes[id], createElement: element,
      documentElement: { dataset: {} }, querySelectorAll: () => [],
    },
    location: { href: "http://127.0.0.1:3479/", replace() { throw new Error("unexpected navigation"); } },
    localStorage: { getItem: () => null, setItem() {} },
  };
  context.window = context;
  vm.createContext(context);
  return { context, nodes, timers };
}
async function settle() { for (let i = 0; i < 12; i++) await Promise.resolve(); }
const timestamp = (delta = 0) => new Date(Date.now() + delta).toISOString();
const row = (i, overrides = {}) => ({ time: timestamp(-i * 60000), event: "fold", protocol: "chat", provider: "p" + i, model: "m" + i, mode: "digest", before: 100 + i, after: 45, ...overrides });

function recordsHarness(records = [], { fetcher, error = "" } = {}) {
  const html = renderRecordsPage({ records, logPath: "fixture.log", now: "now", error });
  const env = environment(html);
  const { context, nodes } = env;
  nodes["f-hours"].value = "24"; nodes["f-provider"].value = "all";
  nodes["f-event"].value = "all"; nodes["f-sort"].value = "time-desc";
  context.fetch = fetcher || (async () => ({ ok: true, json: async () => ({ records, now: "new" }) }));
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  vm.runInContext(script, context);
  return env;
}

test("live records default to the last 24 hours and filter invalid dates", async () => {
  const { nodes } = recordsHarness([row(0), row(1, { provider: "old", time: timestamp(-72 * 3600000) }), row(2, { provider: "invalid", time: "no-date" })]);
  assert.equal(nodes.rows.children.length, 1);
  assert.match(textOf(nodes.rows), /p0/);
  await nodes["f-hours"].emit("change", 0);
  assert.equal(nodes.rows.children.length, 3);
});

test("live records paginate, navigate, select page size and clamp pages", async () => {
  const { nodes } = recordsHarness(Array.from({ length: 130 }, (_, i) => row(i)));
  assert.equal(nodes.rows.children.length, 50);
  assert.equal(nodes["page-prev"].disabled, true);
  assert.equal(nodes["records-pager"].hidden, false);
  await nodes["page-next"].emit("click"); await nodes["page-next"].emit("click");
  assert.equal(nodes.rows.children.length, 30);
  assert.match(nodes["page-info"].textContent, /3 \/ 3/);
  assert.equal(nodes["page-next"].disabled, true);
  await nodes["f-pagesize"].emit("change", 100);
  assert.equal(nodes.rows.children.length, 100);
  assert.match(nodes["page-info"].textContent, /1 \/ 2/);
  await nodes["f-pagesize"].emit("change", 0);
  assert.equal(nodes.rows.children.length, 130);
  assert.equal(nodes["records-pager"].hidden, true);
});

test("filters, search and sorting operate before pagination", async () => {
  const { nodes } = recordsHarness([row(0), row(1, { provider: "p0", event: "skipped", reason: "invalid pairing" }), row(2)]);
  await nodes["f-sort"].emit("change", "before-desc");
  assert.match(textOf(nodes.rows.children[0]), /p2/);
  await nodes["f-provider"].emit("change", "p0");
  assert.equal(nodes.rows.children.length, 2);
  await nodes["f-event"].emit("change", "skipped");
  assert.match(textOf(nodes.rows), /invalid pairing/);
  await nodes["f-q"].emit("input", "nonexistent");
  assert.match(textOf(nodes.rows), /筛选条件/);
  assert.equal(nodes["records-pager"].hidden, true);
});

test("filter changes reset page but successful refresh preserves page and filters", async () => {
  const records = Array.from({ length: 120 }, (_, i) => row(i, { provider: "p" }));
  const { nodes } = recordsHarness(records);
  await nodes["page-next"].emit("click");
  await nodes["records-btn"].emit("click");
  assert.match(nodes["page-info"].textContent, /2 \/ 3/);
  await nodes["f-provider"].emit("change", "p");
  assert.match(nodes["page-info"].textContent, /1 \/ 3/);
  await nodes["records-btn"].emit("click");
  assert.equal(nodes["f-provider"].value, "p");
});

test("manual refresh mode cancels polling and new interval is configurable", async () => {
  const { nodes, timers } = recordsHarness([row(0)]);
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].ms, 30000);
  await nodes["f-seconds"].emit("change", 17);
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].ms, 17000);
  await nodes["f-refresh"].emit("change", "manual");
  assert.equal(timers.size, 0);
  assert.equal(nodes["f-seconds"].disabled, true);
  await nodes["records-btn"].emit("click");
  assert.equal(timers.size, 0);
  await nodes["f-refresh"].emit("change", "auto");
  await nodes["f-seconds"].emit("change", -1);
  assert.equal([...timers.values()][0].ms, 5000);
  assert.equal(timers.size, 1);
});

test("failed HTTP or log refresh preserves previous records and visible error", async () => {
  const { nodes, timers } = recordsHarness([row(0)], { fetcher: async () => ({ ok: true, json: async () => ({ error: "log unavailable", records: [] }) }) });
  await nodes["records-btn"].emit("click");
  assert.match(textOf(nodes.rows), /p0/);
  assert.match(nodes["records-status"].textContent, /log unavailable/);
  assert.equal(timers.size, 1);
});

test("changing refresh mode during a request does not resurrect a timer", async () => {
  let resolve;
  const { nodes, timers } = recordsHarness([row(0)], { fetcher: () => new Promise((done) => { resolve = done; }) });
  const pending = nodes["records-btn"].emit("click");
  assert.equal(nodes["records-btn"].disabled, true);
  await nodes["f-refresh"].emit("change", "manual");
  resolve({ ok: true, json: async () => ({ records: [row(1)] }) });
  await pending;
  assert.equal(timers.size, 0);
  assert.match(textOf(nodes.rows), /p1/);
});

async function bootHarness({ port = 3479, service = "", theme = {} } = {}) {
  const html = await readFile(new URL("../page/index.html", import.meta.url), "utf8");
  const env = environment(html);
  let destination;
  env.context.location.href = "http://wails.localhost/_magpie/plugin/token/index.html";
  env.context.location.replace = (url) => { destination = url; };
  env.context.magpie = { ready: Promise.resolve(theme), service, options: { get: async () => ({ recordPort: port }) } };
  vm.runInContext(await readFile(new URL("../page/boot.js", import.meta.url), "utf8"), env.context);
  await settle();
  return { ...env, destination };
}

test("launcher defaults to the settings page on the configured desktop service", async () => {
  const { destination, timers } = await bootHarness({ port: 4123, theme: { dark: true } });
  assert.equal(destination, "http://127.0.0.1:4123/settings?theme=dark");
  assert.equal(timers.size, 0);
});

test("launcher uses Magpie's service proxy in web mode", async () => {
  const { destination } = await bootHarness({ service: "http://fixture.test/_magpie/plugin/token/_magpie/service/" });
  assert.equal(destination, "http://fixture.test/_magpie/plugin/token/_magpie/service/settings");
});
