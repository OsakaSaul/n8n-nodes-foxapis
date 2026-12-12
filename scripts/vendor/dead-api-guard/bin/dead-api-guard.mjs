#!/usr/bin/env node
// dead-api-guard v0.2 (T9806, T9812 2026-12-11): find calls to dead or retired APIs before they are committed,
// and watch the vendors your code depends on for dated signs they may be going away.
//   dead-api-guard                 scan the lines staged for commit (what the pre-commit hook runs)
//   dead-api-guard <file|dir>...   scan whole files
//   dead-api-guard --list          list the APIs it knows, with status and source
//   dead-api-guard install         add the pre-commit hook to this repository
//   dead-api-guard watch [<file|dir>...] [--domain <site>]... [--deep] [--cik <n>]
//                                  Vendor Death Watch: for each vendor named in the code (or each --domain), the dated
//                                  signs on record. --deep adds the five FoxAPIs company checks (needs FOXAPIS_KEY).
//                                  A sign = an ended or ending API your code calls, or a company check that shows one;
//                                  the vendor's other retirements are listed as context (--all for every one).
//                                  Signals, not a forecast. Exit 0 always (it informs, it does not block).
// Options: --strict (warnings also fail), --json (machine output). Exit 1 when a blocking call is found, 2 on a usage error.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { loadRegistry, scanStaged, scanFiles, formatFindings, shouldFail, describe } from "../lib/guard.mjs";
import { watch, formatWatch, vendorsInFiles } from "../lib/watch.mjs";

const argv = process.argv.slice(2);
const flag = (f) => argv.includes(f);
const strict = flag("--strict"), json = flag("--json");
const VALUE_FLAGS = new Set(["--domain", "--cik", "--top"]);
const values = (f) => argv.flatMap((a, i) => (a === f && argv[i + 1] ? [argv[i + 1]] : []));
const rest = argv.filter((a, i) => !a.startsWith("--") && !VALUE_FLAGS.has(argv[i - 1]));

function walk(p, out = []) {
  let st;
  try { st = fs.statSync(p); } catch { return out; }
  if (st.isFile()) out.push(p);
  else if (st.isDirectory()) {
    for (const n of fs.readdirSync(p)) {
      if (n === ".git" || n === "node_modules") continue;
      walk(path.join(p, n), out);
    }
  }
  return out;
}

function install() {
  let top;
  try { top = execFileSync("git", ["rev-parse", "--git-path", "hooks"], { encoding: "utf8" }).trim(); } catch {
    console.error("dead-api-guard install: not inside a git repository.");
    process.exit(2);
  }
  const hook = path.resolve(top, "pre-commit");
  const self = path.resolve(process.argv[1]).replace(/\\/g, "/");
  const line = `node "${self}"`;
  if (fs.existsSync(hook)) {
    const cur = fs.readFileSync(hook, "utf8");
    if (cur.includes("dead-api-guard")) { console.log(`Already installed in ${hook}`); return; }
    console.error(`A pre-commit hook already exists at ${hook}. Add this line to it yourself:\n  ${line} || exit 1`);
    process.exit(2);
  }
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, `#!/bin/sh\n# dead-api-guard: block commits that add calls to dead or retired APIs\n${line} || exit 1\n`, { mode: 0o755 });
  console.log(`Installed: ${hook}`);
}

async function runWatch() {
  const paths = rest.slice(1);
  let domains = values("--domain").flatMap((d) => d.split(","));
  let mentions = null, calledIds = null;
  const files = (paths.length ? paths : ["."]).flatMap((p) => walk(p));
  if (paths.length || !domains.length) calledIds = new Set(scanFiles(files).map((f) => f.id));
  if (!domains.length) {
    const found = vendorsInFiles(files);
    const top = Number(values("--top")[0]) || 25;
    mentions = new Map(found.map((x) => [x.domain, x.mentions]));
    domains = found.slice(0, top).map((x) => x.domain);
    if (!domains.length) { console.log("Vendor Death Watch: no vendor website found in the code. Name one with --domain."); return; }
  }
  const deep = flag("--deep");
  if (deep && domains.length > 5 && !flag("--yes")) {
    console.error(`--deep runs a paid company check (1 credit each) for ${domains.length} vendors. Narrow it with --domain, or add --yes.`);
    process.exit(2);
  }
  const rows = await watch(domains, { deep, cik: values("--cik")[0] || null, mentions, calledIds });
  console.log(json ? JSON.stringify({ vendors: rows }, null, 1) : formatWatch(rows, { showAll: flag("--all"), calledOnly: !!calledIds }));
}

if (rest[0] === "install") install();
else if (rest[0] === "watch") await runWatch();
else if (flag("--list")) {
  const reg = loadRegistry();
  const scan = new Set(reg.apis.map((a) => a.id));
  const rows = reg.all.map((a) => ({ ...describe(a), scanned: scan.has(a.id) }));
  if (json) console.log(JSON.stringify(rows, null, 1));
  else {
    console.log(`${rows.length} APIs (${scan.size} can be found in code by host or SDK import). Source data: ${reg._what}\n`);
    for (const r of rows) console.log(`${r.scanned ? "*" : " "} ${r.name}: ${r.statusLine}  ${r.details}`);
    console.log("\n* = found in code by this tool. The others are listed for reference: they have no host or import to match.");
  }
} else if (flag("--help") || flag("-h")) {
  console.log(fs.readFileSync(new URL(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//")).map((l) => l.slice(3)).join("\n"));
} else {
  let findings;
  try {
    findings = rest.length ? scanFiles(rest.flatMap((p) => walk(p))) : scanStaged();
  } catch (e) {
    console.error(`dead-api-guard: ${e.message.split("\n")[0]}`);
    process.exit(2);
  }
  if (json) console.log(JSON.stringify({ findings, fail: shouldFail(findings, { strict }) }, null, 1));
  else if (findings.length || rest.length) (shouldFail(findings, { strict }) ? console.error : console.log)(formatFindings(findings, { strict }));
  process.exit(shouldFail(findings, { strict }) ? 1 : 0);
}
