// Retention and manual deletion for this plugin's own fold records.
//
// The gateway middleware can only write to console, so records live as marked
// lines in Magpie's app.log. Deleting them therefore means rewriting that file.
// This module only ever removes lines that contain FOLD_MARK; every other byte
// of the log is kept. The rewrite happens in place (the same file, not a
// replace-by-rename) because Magpie keeps an open append handle on app.log —
// renaming it would leave Magpie writing to a file this plugin then deletes.

import { open } from "node:fs/promises";
import { FOLD_MARK } from "./fold-log.mjs";

const DAY_MS = 24 * 60 * 60 * 1000;
// The whole file is held in memory so a failed in-place writer can restore it.
// Above this size cleanup refuses rather than risk a large allocation.
const MAX_PRUNE_BYTES = 64 * 1024 * 1024;
const NEWLINE = 0x0a;

export const RETENTION_DEFAULT_DAYS = 30;
export const RETENTION_MAX_DAYS = 3650;
export const AUTO_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

export function retentionCutoff(days, now = Date.now()) {
  const safe = Math.max(1, Math.trunc(Number(days) || 0));
  return now - safe * DAY_MS;
}

// "2026/12/08 16:52:24" (local time), the prefix Magpie writes on every line.
export function timestampMs(text) {
  const match = /^(\d{4})\/(\d{2})\/(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(text || ""));
  if (!match) return NaN;
  return new Date(+match[1], +match[2] - 1, +match[3], +match[4], +match[5], +(match[6] || 0)).getTime();
}

// A line is removable only when it carries this plugin's marker AND its own
// timestamp is older than the cutoff. Marker lines without a parseable
// timestamp are kept: they cannot be aged safely.
export function shouldRemoveLine(line, { cutoffMs = Infinity, all = false } = {}) {
  const buffer = Buffer.isBuffer(line) ? line : Buffer.from(String(line), "utf8");
  if (!buffer.includes(FOLD_MARK)) return false;
  if (all) return true;
  const at = timestampMs(buffer.toString("utf8"));
  return Number.isFinite(at) && at < cutoffMs;
}

function filterLines(lines, decision) {
  const kept = [];
  let removed = 0;
  for (const line of lines) {
    if (decision(line)) removed++;
    else kept.push(line);
  }
  return { lines: kept, removed };
}

// Pure helper used by tests and docs. Accepts a string and returns the text
// with removable record lines dropped (line endings of kept lines preserved).
export function pruneLogText(text, options = {}) {
  const chunks = String(text ?? "").match(/[^\n]*\n|[^\n]+$/g) || [];
  const result = filterLines(chunks, (chunk) => shouldRemoveLine(chunk, options));
  return { text: result.lines.join(""), removed: result.removed };
}

async function readAll(handle, buffer, position) {
  let done = 0;
  while (done < buffer.length) {
    const { bytesRead } = await handle.read(buffer, done, buffer.length - done, position + done);
    if (!bytesRead) break;
    done += bytesRead;
  }
  return done;
}

async function writeAll(handle, buffer, position) {
  let done = 0;
  while (done < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, done, buffer.length - done, position + done);
    if (!bytesWritten) throw new Error("日志写入被中断");
    done += bytesWritten;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Give the log a moment to become idle so a concurrent append is unlikely to
// land inside the read/write window. Anything appended after the snapshot is
// copied through untouched below, but a quiet file is still safer.
async function waitQuiet(handle, waitMs, initialSize) {
  if (!waitMs || waitMs <= 0) return initialSize;
  const deadline = Date.now() + waitMs;
  let last = initialSize;
  while (Date.now() < deadline) {
    await sleep(100);
    const now = (await handle.stat()).size;
    if (now === last) return now;
    last = now;
  }
  return (await handle.stat()).size;
}

async function pruneLogFileUnlocked(file, { cutoffMs = Infinity, all = false, waitQuietMs = 0 } = {}) {
  const handle = await open(file, "r+");
  try {
    const initial = (await handle.stat()).size;
    if (!initial) return { removed: 0, bytesBefore: 0, bytesAfter: 0, freed: 0 };

    const size = await waitQuiet(handle, waitQuietMs, initial);
    if (size > MAX_PRUNE_BYTES) {
      throw new Error("日志超过 64 MB，为避免一次性占用过多内存，本次不自动清理");
    }

    const snapshot = Buffer.alloc(size);
    const read = await readAll(handle, snapshot, 0);
    const capped = snapshot.subarray(0, read);

    // Bytes another writer appended after our snapshot are not records we
    // judged, so append them back unchanged.
    const grown = (await handle.stat()).size;
    let tail = Buffer.alloc(0);
    if (grown > size) {
      tail = Buffer.alloc(grown - size);
      await readAll(handle, tail, size);
    }

    const result = filterLines(
      (function splitIntoLines(buffer) {
        const lines = [];
        let start = 0;
        while (start < buffer.length) {
          const nl = buffer.indexOf(NEWLINE, start);
          const end = nl < 0 ? buffer.length : nl + 1;
          lines.push(buffer.subarray(start, end));
          start = end;
        }
        return lines;
      })(capped),
      (line) => shouldRemoveLine(line, { cutoffMs, all }),
    );

    const bytesBefore = size + tail.length;
    if (!result.removed) {
      return { removed: 0, bytesBefore, bytesAfter: bytesBefore, freed: 0 };
    }

    const next = Buffer.concat([...result.lines, tail]);
    try {
      await writeAll(handle, next, 0);
      await handle.truncate(next.length);
    } catch (error) {
      // Put the original bytes back if the in-place rewrite failed halfway.
      try {
        await writeAll(handle, capped, 0);
        await handle.truncate(capped.length);
      } catch { /* best effort; surface the original error */ }
      throw error;
    }
    return {
      removed: result.removed,
      bytesBefore,
      bytesAfter: next.length,
      freed: bytesBefore - next.length,
    };
  } finally {
    await handle.close();
  }
}

// Serialize writes to the same log: the host can run an automatic pass and a
// user-triggered one at the same time. Never rejects a queued call because an
// earlier one failed.
const queues = new Map();

export function pruneLogFile(file, options = {}) {
  const previous = queues.get(file) || Promise.resolve();
  const next = previous.catch(() => {}).then(() => pruneLogFileUnlocked(file, options));
  queues.set(file, next);
  next.catch(() => {}).then(() => {
    if (queues.get(file) === next) queues.delete(file);
  });
  return next;
}