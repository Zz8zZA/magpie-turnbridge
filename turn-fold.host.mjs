// Local service for the plugin. The gateway middleware runs inside moejs and can
// only write to the log; this host part runs under Magpie's runtime, reads that
// log, and serves the plugin's whole UI on 127.0.0.1 — the same all-in-one-page
// pattern as magpie-model-lab. The sidebar page (page/index.html) is a thin
// launcher that navigates this frame here; the page shows the live fold records
// and, on /settings, the settings form. The host writes plugin options directly
// to plugins.json; Magpie watches that file and reloads the plugin host. The
// middleware reads those options per request through ctx.options.

import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { readFile, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { homedir } from "node:os";
import { findFoldLog, parseFoldRecords, readLogTail } from "./src/fold-log.mjs";
import { AUTO_PRUNE_INTERVAL_MS, pruneLogFile, retentionCutoff } from "./src/records-retention.mjs";
import { renderRecordsPage } from "./src/records-page.mjs";
import { normalizeOptions, DEFAULTS } from "./src/options.mjs";
import { clampInt } from "./src/shared.mjs";
import { configuredModels } from "./src/provider-catalog.mjs";

const DEFAULT_PORT = 3479;
const PLUGIN_NAME = "magpie-turn-fold";
const SETTINGS_FILE = new URL("./page/settings.html", import.meta.url);
const CONFIG_DIR = path.join(homedir(), ".config", "magpie");
const DEFAULT_PLUGINS_FILE = path.join(CONFIG_DIR, "plugins.json");
const services = new Map();
const activeServers = new Set();
let cache = { at: 0, file: "", records: [], error: "" };
let hostOptions = {};
let lastAutoPrune = { file: "", at: 0, removed: 0, freed: 0, error: "" };
let autoPruneInFlight = false;
const hits = { fetch: 0, iframe: 0, jsonp: 0, prune: 0 };

// The settings page persists through this host by writing the plugin's options
// into plugins.json directly. Magpie watches that file and restarts this host
// on its own, so the POST can reply immediately instead of shelling out to
// `magpie plugin options` (which would restart the very process serving it and
// hang the request). ctx.options reads the same file back, so edits apply on
// the next request. hostOptions.pluginsFile lets tests point at a temp file.
function pluginsFile() {
  return typeof hostOptions.pluginsFile === "string" && hostOptions.pluginsFile
    ? hostOptions.pluginsFile : DEFAULT_PLUGINS_FILE;
}

// Mutating requests (saving settings, deleting records) need a token that only
// the pages served by this host know. It is embedded into every page we serve
// and sent back in `x-turn-fold-token`; a cross-site page can neither read that
// HTML across origins nor make a null-origin iframe read it for it.
//
// This is a CSRF guard, not user authentication: any local process can read the
// token file (or edit plugins.json directly), and listening on 127.0.0.1 is
// still the primary boundary. Persisted next to plugins.json so the host
// restart that follows a save does not invalidate pages that are already open.
const CONTROL_TOKEN_RE = /^[a-f0-9]{48}$/;

function controlTokenFile() {
  return path.join(path.dirname(pluginsFile()), "turn-fold-host.token");
}

function loadControlToken() {
  const file = controlTokenFile();
  try {
    const token = readFileSync(file, "utf8").trim();
    if (CONTROL_TOKEN_RE.test(token)) return token;
  } catch { /* create one below */ }
  const token = randomBytes(24).toString("hex");
  try {
    writeFileSync(file, token + "\n", { mode: 0o600 });
  } catch {
    // The pages still work, but a host restart (which follows every save) would
    // rotate an in-memory token and require reloading the page.
    console.warn("[magpie-turn-fold] could not persist the control token: " + file);
  }
  return token;
}

function controlTokenValid(req, token) {
  const given = String(req.headers["x-turn-fold-token"] || "");
  if (!token || given.length !== token.length) return false;
  try {
    return timingSafeEqual(Buffer.from(given, "utf8"), Buffer.from(token, "utf8"));
  } catch {
    return false;
  }
}

function injectControlToken(html, token) {
  const script = `<script>window.__TURN_FOLD_TOKEN__=${JSON.stringify(String(token || ""))};</script>`;
  if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, script + "</head>");
  if (/<head(\s[^>]*)?>/i.test(html)) return html.replace(/<head(\s[^>]*)?>/i, (match) => match + script);
  return script + html;
}

function findEntry(list) {
  return list.find((entry) => entry && typeof entry.spec === "string" && /magpie-(?:turn-fold|turnbridge)/i.test(entry.spec))
    || list.find((entry) => entry && entry.options && typeof entry.options === "object" && "maxRuns" in entry.options)
    || null;
}

async function readOptionsFromDisk() {
  try {
    const raw = JSON.parse(await readFile(pluginsFile(), "utf8"));
    const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.plugins) ? raw.plugins : null);
    if (!list) return null;
    const entry = findEntry(list);
    return entry && entry.options && typeof entry.options === "object" ? entry.options : null;
  } catch {
    return null;
  }
}

async function persistOptions(value) {
  const file = pluginsFile();
  const raw = JSON.parse(await readFile(file, "utf8"));
  const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.plugins) ? raw.plugins : null);
  if (!list) throw new Error("plugins.json 结构无法识别");
  const entry = findEntry(list);
  if (!entry) throw new Error("在 plugins.json 里找不到 magpie-turn-fold 条目");
  const existing = entry.options && typeof entry.options === "object" ? { ...entry.options } : {};
  for (const key of ["foldMode", "rules", "maxRuns", "keepRecentRuns", "handoffKeepRuns", "matchAll", "providers", "origins"]) {
    delete existing[key];
  }
  entry.options = { ...existing, ...value };
  const tmp = file + ".tf-" + process.pid + "-" + Date.now() + ".tmp";
  await writeFile(tmp, JSON.stringify(raw, null, 2));
  await rename(tmp, file);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new Error("body too large")); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res, status, value) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    // The plugin page runs in a sandboxed frame whose origin is opaque
    // ("Origin: null"), so cross-origin reads of this loopback endpoint must be
    // allowed. "*" matches the null origin for a non-credentialed request.
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, HEAD, POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "vary": "Origin",
  });
  res.end(JSON.stringify(value));
}

function originOf(provider) {
  const direct = [provider.responses, provider.anthropic, provider.chat, provider.completions, provider.website, provider.baseUrl, provider.url, provider.baseAPI];
  for (const value of direct) {
    if (typeof value === "string" && /^https?:\/\//i.test(value)) {
      try { return new URL(value).host; } catch { /* keep scanning */ }
    }
  }
  for (const value of Object.values(provider || {})) {
    if (typeof value === "string" && /^https?:\/\//i.test(value)) {
      try { return new URL(value).host; } catch { /* keep scanning */ }
    }
  }
  return "";
}

// The provider chips on the settings page come from the user's real provider
// list, read straight from Magpie's providers.json (no bridge on 127.0.0.1).
async function providersList() {
  try {
    const file = path.join(homedir(), ".config", "magpie", "providers.json");
    const raw = JSON.parse(await readFile(file, "utf8"));
    const arr = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.providers) ? raw.providers : []);
    return arr
      .filter((entry) => entry && typeof entry === "object")
      .map((entry) => ({ id: entry.id, name: typeof entry.name === "string" ? entry.name : entry.id,
        origin: originOf(entry), models: configuredModels(entry) }))
      .filter((entry) => typeof entry.id === "string" && entry.id)
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  } catch {
    return [];
  }
}

function portOf(options) {
  const port = Number(options && options.recordPort);
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : DEFAULT_PORT;
}

function hostAllowed(req) {
  const host = String(req.headers.host || "").toLowerCase();
  const bare = host.replace(/:\d+$/, "");
  return bare === "127.0.0.1" || bare === "localhost" || bare === "[::1]" || bare.endsWith(".localhost");
}

function retentionDaysOf(options) {
  return clampInt(options?.recordRetentionDays, DEFAULTS.recordRetentionDays, 0, 3650);
}

function recordLogOf(options) {
  const recordLog = typeof options?.recordLog === "string" ? options.recordLog : "";
  return findFoldLog(recordLog || options?.appLog);
}

// Options saved through the settings page live in hostOptions between host
// restarts; the closure passed to the server has the startup snapshot.
function currentOptions(options) {
  return { ...(options || {}), ...(hostOptions || {}) };
}

function replaceHostOptions(value) {
  const next = { ...(hostOptions || {}) };
  for (const key of ["foldMode", "rules", "maxRuns", "keepRecentRuns", "handoffKeepRuns", "matchAll", "providers", "origins"]) {
    delete next[key];
  }
  hostOptions = { ...next, ...value };
}

// Auto cleanup runs at most once an hour per log file. It only ever removes
// lines this plugin wrote; the rest of Magpie's app.log is left byte for byte.
async function autoPruneOnce(options, now) {
  const days = retentionDaysOf(options);
  if (days <= 0) return null;
  const file = recordLogOf(options);
  if (!file) return null;
  if (lastAutoPrune.file === file && now - lastAutoPrune.at < AUTO_PRUNE_INTERVAL_MS) return null;
  if (autoPruneInFlight) return null;
  autoPruneInFlight = true;
  try {
    const result = await pruneLogFile(file, { cutoffMs: retentionCutoff(days, now), waitQuietMs: 300 });
    if (result.removed) cache = { at: 0, file: "", records: [], error: "" };
    // Record the outcome after the attempt, not before it: the records page can
    // then tell "cleaned now" from "skipped or failed", instead of always
    // showing a last-run time that proves nothing.
    lastAutoPrune = { file, at: now, removed: result.removed, freed: result.freed, error: "" };
    return result;
  } catch (error) {
    // Retention must never stop the records page from reading the log.
    lastAutoPrune = {
      file,
      at: now,
      removed: 0,
      freed: 0,
      error: error && error.message ? error.message : String(error),
    };
    return null;
  } finally {
    autoPruneInFlight = false;
  }
}

// Surfaced on /config.json so the records page can show why automatic cleanup
// did not happen (for example a log larger than the in-place rewrite limit).
function retentionState(config) {
  const days = retentionDaysOf(config);
  return {
    days,
    lastAt: lastAutoPrune.at || 0,
    lastFile: lastAutoPrune.file || "",
    lastRemoved: lastAutoPrune.removed || 0,
    lastFreed: lastAutoPrune.freed || 0,
    lastError: days > 0 ? lastAutoPrune.error || "" : "",
  };
}

async function recordsOf(options) {
  const now = Date.now();
  const file = recordLogOf(options);
  if (!file) {
    cache = { at: now, file: "", records: [], error: "没有找到 Magpie 的 app.log" };
    return cache;
  }
  await autoPruneOnce(currentOptions(options), now);
  if (cache.at && now - cache.at < 1000 && cache.file === file) return cache;
  try {
    const records = parseFoldRecords(await readLogTail(file, 5000)).slice(-500);
    cache = { at: now, file, records, error: "" };
  } catch (error) {
    cache = { at: now, file, records: [], error: error?.message || String(error) };
  }
  return cache;
}

function sendHtml(res, status, html, port, controlToken) {
  // Magpie renders plugin service pages inside a sandboxed frame, so this page's
  // origin is opaque ("null"). `connect-src 'self'` would match nothing there and
  // silently block every fetch to this loopback service (settings load + save).
  // List the concrete loopback origins — the same approach magpie-model-lab uses —
  // so the page can reach this server from a null-origin sandbox.
  const own = `http://127.0.0.1:${port} http://localhost:${port}`;
  // Do not emit frame-ancestors here. Linux Magpie validates this directive
  // before embedding the page and rejects the wildcard form, while the page
  // service itself has no trusted parent origin to enumerate.
  const policy = `default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' ${own}; connect-src 'self' ${own}; img-src 'self' data:`;
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "content-security-policy": policy,
  });
  res.end(injectControlToken(html, controlToken));
}

const MAX_ATTEMPTS = 75;
const RETRY_MS = 300;

function createRecordsServer(port, options) {
  const controlToken = loadControlToken();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);
    if (!hostAllowed(req)) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      res.end("forbidden");
      return;
    }
    // A sandboxed (null-origin) page's JSON POST is a non-simple cross-origin
    // request, so the browser sends an OPTIONS preflight first. Answer it here or
    // every settings save dies before the POST reaches the handler.
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-origin": req.headers.origin || "*",
        "access-control-allow-methods": "GET, HEAD, POST, OPTIONS",
        "access-control-allow-headers": "content-type, x-turn-fold-token",
        "access-control-max-age": "600",
        "vary": "Origin",
      });
      res.end();
      return;
    }
    if (url.pathname === "/config.json") {
      if (req.method === "GET" || req.method === "HEAD") {
        const live = hostOptions.recordCli === false ? null : await readOptionsFromDisk();
        const raw = { ...DEFAULTS, recordPort: DEFAULT_PORT, ...hostOptions, ...(live || {}) };
        if (!(live && live.modeConfigs) && !(hostOptions && hostOptions.modeConfigs)) delete raw.modeConfigs;
        const config = { ...normalizeOptions(raw), recordPort: clampInt(raw.recordPort, DEFAULT_PORT, 1024, 65535) };
        sendJson(res, 200, { config, retention: retentionState(config) });
        return;
      }
      if (req.method === "POST") {
        // Saving settings changes what the plugin does to future requests, so it
        // needs the page token even though reading the config stays open. Without
        // this, any web page could POST a JSON body here (a "simple" request
        // needs no preflight when it uses text/plain) and disable the plugin.
        if (!controlTokenValid(req, controlToken)) {
          sendJson(res, 403, { error: "缺少或错误的控制令牌，请刷新页面后重试" });
          return;
        }
        if (!String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
          sendJson(res, 415, { error: "需要 application/json 请求体" });
          return;
        }
        let body;
        try { body = JSON.parse(await readBody(req, 64 * 1024)); }
        catch (error) { sendJson(res, 400, { error: "无效的 JSON：" + (error?.message || error) }); return; }
        if (!body || typeof body !== "object") { sendJson(res, 400, { error: "需要 JSON 对象" }); return; }
        const normalized = normalizeOptions(body);
        const recordPort = clampInt(body.recordPort, hostOptions.recordPort || DEFAULT_PORT, 1024, 65535);
        const value = { ...normalized, recordPort };
        if (hostOptions.recordCli === false) {
          replaceHostOptions(value);
          sendJson(res, 200, { config: value });
          return;
        }
        try {
          await persistOptions(value);
        } catch (error) {
          sendJson(res, 500, { error: "保存失败：" + (error?.message || error) });
          return;
        }
        replaceHostOptions(value);
        // plugins.json is the source of truth; Magpie watches it and restarts
        // this host on its own, so reply now — before that restart — instead of
        // waiting on a command that would kill the process serving this request.
        sendJson(res, 200, { config: value, persisted: true });
        return;
      }
      res.writeHead(405, { allow: "GET, HEAD, POST", "content-type": "text/plain; charset=utf-8" });
      res.end("method not allowed");
      return;
    }
    if (url.pathname === "/records/prune") {
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST, OPTIONS", "content-type": "text/plain; charset=utf-8" });
        res.end("method not allowed");
        return;
      }
      // Deletion edits Magpie's own log, so unlike the read endpoints this
      // one requires the page token and refuses non-local page origins and
      // simple (non-JSON) requests. Magpie's sandboxed frame shows up as the
      // opaque origin "null".
      if (!controlTokenValid(req, controlToken)) {
        sendJson(res, 403, { error: "缺少或错误的控制令牌，请刷新页面后重试" });
        return;
      }
      const origin = String(req.headers.origin || "");
      if (origin && origin !== "null") {
        let localOrigin = false;
        try {
          const host = new URL(origin).hostname.toLowerCase();
          localOrigin = host === "127.0.0.1" || host === "localhost" || host === "[::1]";
        } catch { /* malformed origin */ }
        if (!localOrigin) {
          sendJson(res, 403, { error: "仅允许本机页面删除记录" });
          return;
        }
      }
      if (!String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
        sendJson(res, 415, { error: "需要 application/json 请求体" });
        return;
      }
      let raw;
      try { raw = await readBody(req, 64 * 1024); }
      catch { sendJson(res, 400, { error: "请求体过大或读取失败" }); return; }
      let body = {};
      if (raw.trim()) {
        try { body = JSON.parse(raw); }
        catch (error) { sendJson(res, 400, { error: "无效的 JSON：" + (error?.message || error) }); return; }
      }
      if (!body || typeof body !== "object") { sendJson(res, 400, { error: "需要 JSON 对象" }); return; }
      const live = currentOptions(options);
      const all = body.all === true;
      const days = all ? 0 : clampInt(body.olderThanDays, retentionDaysOf(live), 0, 3650);
      if (!all && days <= 0) {
        sendJson(res, 400, { error: "未设置保留天数：请选择删除范围，或在设置里启用记录保留" });
        return;
      }
      const file = recordLogOf(live);
      if (!file) { sendJson(res, 404, { error: "没有找到 Magpie 的 app.log" }); return; }
      try {
        hits.prune++;
        const now = Date.now();
        const result = await pruneLogFile(file, {
          all,
          cutoffMs: all ? -Infinity : retentionCutoff(days, now),
          waitQuietMs: 600,
        });
        cache = { at: 0, file: "", records: [], error: "" };
        lastAutoPrune = { file, at: now };
        sendJson(res, 200, {
          ok: true,
          all,
          days,
          removed: result.removed,
          freed: result.freed,
          bytesBefore: result.bytesBefore,
          bytesAfter: result.bytesAfter,
          logPath: file,
        });
      } catch (error) {
        sendJson(res, 500, { error: "删除失败：" + (error?.message || error) });
      }
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { allow: "GET, HEAD", "content-type": "text/plain; charset=utf-8" });
      res.end("read only");
      return;
    }
    if (url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ ok: true, port, app: "magpie-turn-fold", hits }));
      return;
    }
    if (url.pathname === "/records.json" || url.pathname === "/records.js") {
      const state = await recordsOf(options);
      const last = Math.max(1, Math.min(500, Number(url.searchParams.get("last")) || 500));
      const payload = JSON.stringify({
        records: state.records.slice(-last),
        logPath: state.file || "",
        error: state.error || "",
        now: new Date().toLocaleString("zh-CN", { hour12: false }),
      });
      const cb = url.searchParams.get("cb") || "";
      if (cb) hits.jsonp++; else hits.fetch++;
      const safe = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(cb);
      if (cb && !safe) {
        res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
        res.end("invalid callback");
        return;
      }
      res.writeHead(200, {
        "content-type": cb ? "application/javascript; charset=utf-8" : "application/json; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        // The sandboxed settings page is another origin (often opaque "null");
        // the data is only fold metadata, so allow it to read this loopback endpoint.
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, HEAD, POST, OPTIONS",
        "access-control-allow-headers": "content-type",
        "vary": "Origin",
      });
      // A timed-out page may already have removed its callback.
      res.end(cb ? "try{" + cb + "(" + payload + ");}catch(e){}" : payload);
      return;
    }
    if (url.pathname === "/providers.json") {
      sendJson(res, 200, { providers: await providersList() });
      return;
    }
    if (url.pathname === "/settings" || url.pathname === "/settings/") {
      try {
        const html = await readFile(SETTINGS_FILE, "utf8");
        sendHtml(res, 200, html, port, controlToken);
      } catch (error) {
        res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        res.end("settings unavailable: " + (error?.message || error));
      }
      return;
    }
    if (url.pathname !== "/" && url.pathname !== "/records") {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
    const state = await recordsOf(options);
    const last = Math.max(1, Math.min(500, Number(url.searchParams.get("last")) || 500));
    if (url.searchParams.get("embed")) hits.iframe++;
    sendHtml(res, 200, renderRecordsPage({
      records: state.records.slice(-last),
      logPath: state.file ? state.file + (state.error ? " (" + state.error + ")" : "") : state.error,
      error: state.error,
      now: new Date().toLocaleString("zh-CN", { hour12: false }),
    }), port, controlToken);
  });
  return server;
}

// Resolve on the first listening/error event; never rejects, so retries can run.
function listenOnce(server, port) {
  return new Promise((resolve) => {
    const cleanup = () => {
      server.removeListener("listening", onListening);
      server.removeListener("error", onError);
    };
    const onListening = () => { cleanup(); resolve({ listening: true }); };
    const onError = (error) => { cleanup(); resolve({ listening: false, error }); };
    server.once("listening", onListening);
    server.once("error", onError);
    server.listen(port, "127.0.0.1");
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function start(options = {}) {
  const port = portOf(options);
  const key = String(port);
  if (services.has(key)) return services.get(key);

  const started = (async () => {
    // A previous plugin host may still hold the port for a moment after a
    // restart, so keep retrying instead of giving up on the first refusal.
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const server = createRecordsServer(port, options);
      const result = await listenOnce(server, port);
      if (result.listening) {
        server.requestTimeout = 10000;
        server.maxHeadersCount = 40;
        server.on("error", (error) => {
          console.warn("[magpie-turn-fold] records service error: " + (error?.message || error));
        });
        // Do not unref: the server must keep this host process alive so the
        // page can reach it at any time, not only right after start.
        activeServers.add(server);
        server.on("close", () => activeServers.delete(server));
        // Hourly automatic retention while the host is running. Page loads also
        // trigger a throttled pass; both only remove this plugin's record lines.
        const timer = setInterval(() => {
          void autoPruneOnce(currentOptions(options), Date.now());
        }, AUTO_PRUNE_INTERVAL_MS);
        if (typeof timer.unref === "function") timer.unref();
        server.on("close", () => clearInterval(timer));
        console.log("[magpie-turn-fold] records service on http://127.0.0.1:" + port + "/");
        return { port, listening: true };
      }
      const code = result.error && result.error.code;
      if (attempt < MAX_ATTEMPTS && (code === "EADDRINUSE" || code === "EACCES")) {
        await sleep(RETRY_MS);
        continue;
      }
      console.warn("[magpie-turn-fold] records service on 127.0.0.1:" + port + " failed: " + (result.error?.message || result.error));
      return { port, listening: false };
    }
    return { port, listening: false };
  })();

  services.set(key, started);
  // A failed (or later closed) attempt must not be cached forever, or a fresh
  // host start would keep returning the dead promise instead of retrying.
  started.then((result) => { if (!result.listening) services.delete(key); });
  return started;
}

// Tests (and a host teardown) need a way to release the kept-alive servers.
function closeAll() {
  for (const server of activeServers) {
    try { server.close(); } catch { /* already closing */ }
  }
  activeServers.clear();
  services.clear();
}

export default {
  id: "magpie-turn-fold",
  server: async (_input, options) => {
    hostOptions = options && typeof options === "object" ? options : {};
    await start(options || {});
    return {};
  },
  close: closeAll,
};