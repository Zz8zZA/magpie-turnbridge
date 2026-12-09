import { existsSync } from "node:fs";
import { open } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// The gateway middleware can only write to console. Both the CLI helper and
// the local records service read the same lines back from Magpie's app log.

export const FOLD_MARK = "[magpie-turn-fold]";

export function foldLogCandidates(appLog) {
  const list = [];
  if (typeof appLog === "string" && appLog) list.push(appLog);
  if (process.env.MAGPIE_LOG) list.push(process.env.MAGPIE_LOG);
  const home = os.homedir();
  if (process.platform === "win32") {
    for (const root of [process.env.LOCALAPPDATA, process.env.APPDATA]) {
      if (root) list.push(path.join(root, "magpie", "logs", "app.log"));
    }
  } else if (process.platform === "darwin") {
    list.push(path.join(home, "Library", "Logs", "magpie", "app.log"));
    list.push(path.join(home, "Library", "Application Support", "magpie", "logs", "app.log"));
  } else {
    list.push(path.join(process.env.XDG_STATE_HOME || path.join(home, ".local", "state"), "magpie", "logs", "app.log"));
    list.push(path.join(home, ".local", "share", "magpie", "logs", "app.log"));
    list.push(path.join(home, ".config", "magpie", "logs", "app.log"));
  }
  return list;
}

export function findFoldLog(appLog) {
  return foldLogCandidates(appLog).find((file) => file && existsSync(file)) || "";
}

export async function readLogTail(file, lines = 5000) {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    const guess = Math.min(size, Math.max(256 * 1024, lines * 400));
    const buffer = Buffer.alloc(guess);
    await handle.read(buffer, 0, guess, Math.max(0, size - guess));
    const text = buffer.toString("utf8");
    const split = text.split(/\r?\n/);
    if (size > guess) split.shift(); // drop the probably-partial first line
    return split.slice(-lines);
  } finally {
    await handle.close();
  }
}

export function timestampOf(line) {
  const match = line.match(/^(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2})/);
  return match ? match[1] : "";
}

function parseLegacy(text) {
  const match = text.match(/^(responses|chat|anthropic)\s+(\S+)\s+(\d+)\s+->\s+(\d+)\s+runs\s+\(mode=(\w+)\)/);
  if (!match) return null;
  return {
    protocol: match[1],
    provider: match[2],
    before: Number(match[3]),
    after: Number(match[4]),
    mode: match[5],
  };
}

export function parseFoldRecords(lines) {
  const records = [];
  for (const line of lines) {
    const at = line.indexOf(FOLD_MARK);
    if (at < 0) continue;
    const body = line.slice(at + FOLD_MARK.length).trim();
    let record = null;
    if (body.startsWith("{")) {
      try {
        record = JSON.parse(body);
      } catch { /* fall through to the legacy form */ }
    }
    if (!record) record = parseLegacy(body);
    if (!record) continue;
    if (record.event !== "fold" && record.event !== "skipped") record.event = "fold";
    records.push({ time: timestampOf(line), ...record });
  }
  return records;
}