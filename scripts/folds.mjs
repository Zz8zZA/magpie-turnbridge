// Reads Magpie's app log and prints the fold records this plugin wrote.
//
// The gateway middleware can only write to the log. This helper runs on the
// user's Node, outside Magpie, and turns those lines into a table for testing.
//
//   npm run folds
//   npm run folds -- --last 50
//   npm run folds -- --json
//   npm run folds -- --path "C:\Users\me\AppData\Local\magpie\logs\app.log"

import { findFoldLog, foldLogCandidates, parseFoldRecords, readLogTail } from "../src/fold-log.mjs";

function usage() {
  console.log(`Usage: npm run folds -- [options]

  --path <file>   Magpie app.log (default: the usual place for this system)
  --tail <n>      read the last n lines of the log (default: 5000)
  --last <n>      print the last n fold records (default: 20)
  --json          print the records as JSON
  --help          show this help`);
}

function argumentsOf(argv) {
  const out = { path: "", tail: 5000, last: 20, json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--json") out.json = true;
    else if (arg === "--path") out.path = argv[++i] || "";
    else if (arg === "--tail") out.tail = Math.max(1, Number(argv[++i]) || out.tail);
    else if (arg === "--last") out.last = Math.max(1, Number(argv[++i]) || out.last);
    else if (!arg.startsWith("-") && !out.path) out.path = arg;
  }
  return out;
}

function printTable(records) {
  if (!records.length) {
    console.log("No fold records found yet. Let a request pass the maxRuns threshold, then run this again.");
    return;
  }
  const header = ["TIME", "EVENT", "PROTOCOL", "PROVIDER", "MODE", "BEFORE", "AFTER", "EPOCH", "CUT"];
  const rows = records.map((record) => [
    record.time || "-",
    record.event || "fold",
    record.protocol || "-",
    record.provider || "-",
    record.mode || "-",
    String(record.before ?? "-"),
    String(record.after ?? "-"),
    String(record.epoch ?? "-"),
    String(record.cut ?? "-"),
  ]);
  const widths = header.map((name, i) => Math.max(name.length, ...rows.map((row) => row[i].length)));
  const line = (row) => row.map((value, i) => (i < 2 ? value.padEnd(widths[i]) : value.padStart(widths[i]))).join("  ");
  console.log(line(header));
  console.log(widths.map((width) => "-".repeat(width)).join("  "));
  for (const row of rows) console.log(line(row));
}

async function main() {
  const args = argumentsOf(process.argv.slice(2));
  if (args.help) {
    usage();
    return;
  }
  const file = args.path || findFoldLog();
  if (!file) {
    console.error("No Magpie app.log found. Tried:");
    for (const candidate of foldLogCandidates()) console.error("  " + candidate);
    console.error("Pass one with --path <file>. `magpie log --path` prints it.");
    process.exitCode = 2;
    return;
  }
  const records = parseFoldRecords(await readLogTail(file, args.tail)).slice(-args.last);
  if (args.json) {
    console.log(JSON.stringify(records, null, 2));
    return;
  }
  printTable(records);
  console.error(`\n${records.length} record(s) from ${file}`);
}

main().catch((error) => {
  console.error(error && error.message ? error.message : String(error));
  process.exitCode = 1;
});