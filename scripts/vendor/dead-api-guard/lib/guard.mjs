// guard.mjs v0.1 (T9806, 2026-12-11): the checks behind the CLI, the pre-commit hook and the MCP server.
// Facts come only from data/dead-apis.json (copied from the FoxAPIs dead-API registry with each entry's dated source).
// Nothing here calls the network.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { detect, normalize } from "./detect.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const DATA_FILE = path.join(here, "..", "data", "dead-apis.json");
export const HUB = "https://foxapis.com/dead-apis/";
export const IGNORE_MARK = /dead-api-guard:\s*ignore/i;

// Files that name dead APIs on purpose or are generated: never scanned.
const SKIP_FILE = [
  /(^|\/)node_modules\//,
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb|composer\.lock|Gemfile\.lock|poetry\.lock|Cargo\.lock)$/,
  /\.(min\.js|map|png|jpe?g|gif|webp|ico|pdf|zip|gz|woff2?|ttf|eot|mp4|mp3|wasm)$/i,
  /(^|\/)dead-api-guard\/(data|test)\//,
];
const MAX_BYTES = 1024 * 1024;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const longDate = (iso) => {
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  return y && m && d ? `${d} ${MONTHS[m - 1]} ${y}` : String(iso);
};

export function loadRegistry(file = DATA_FILE) {
  const reg = JSON.parse(fs.readFileSync(file, "utf8"));
  // A "moved" entry (an API that changed or was restricted, not shut down) is only matched on its own endpoint paths:
  // matching its whole host would flag calls that still work.
  const apis = normalize(reg).apis.filter((a) => (a.hosts.length || a.sdk.length) && !(a.status === "moved" && !a.endpoints.length && !a.sdk.length));
  return { ...reg, apis, all: reg.apis };
}

// block: the API has ended (or its announced end date has passed). warn: an end date is announced, or the API moved.
export function severity(api, today = new Date().toISOString().slice(0, 10)) {
  if (api.status === "ended") return "block";
  if (api.status === "scheduled" && api.date && api.date <= today) return "block";
  return "warn";
}

export function statusLine(api, today = new Date().toISOString().slice(0, 10)) {
  const when = api.date ? longDate(api.date) : api.date_text || "";
  if (api.status === "ended") return `Shut down${when ? " " + (api.date ? "on " + when : when) : ""}.`;
  if (api.status === "scheduled") {
    if (api.date && api.date <= today) return `End date passed (${when}).`;
    return `End date announced${when ? ": " + (api.date ? when : when.replace(/^in /, "")) : ""}.`;
  }
  return `Moved or restricted${when ? " " + (api.date ? "on " + when : when) : ""}.`;
}

export function describe(api, today) {
  return {
    id: api.id,
    name: api.name,
    status: api.status,
    severity: severity(api, today),
    statusLine: statusLine(api, today),
    summary: api.summary || "",
    source: api.source ? { url: api.source.url, read_on: api.source.read_on } : null,
    replacement: Array.isArray(api.successor) && api.successor.length ? api.successor[0] : null,
    details: HUB + "#" + api.id,
  };
}

// Scan one text. onlyLines (a Set of 1-based line numbers) keeps findings on those lines only, e.g. the lines a commit adds.
export function scanText(text, { file = "(input)", onlyLines = null, registry = loadRegistry(), today } = {}) {
  const lines = String(text).split("\n");
  const byId = new Map(registry.apis.map((a) => [a.id, a]));
  const out = [];
  for (const m of detect(String(text), registry)) {
    const lineNo = m.line + 1;
    if (onlyLines && !onlyLines.has(lineNo)) continue;
    if (IGNORE_MARK.test(lines[m.line] || "")) continue;
    const api = byId.get(m.apiId);
    const ep = m.endpointId ? api.endpoints.find((e) => e.id === m.endpointId) : null;
    out.push({ file, line: lineNo, kind: m.kind, match: m.urlText.slice(0, 160), endpoint: ep ? ep.name || ep.id : null, ...describe(api, today) });
  }
  return out;
}

export function skipFile(file, ignore = null) {
  const f = file.replace(/\\/g, "/");
  return SKIP_FILE.some((re) => re.test(f)) || !!(ignore && ignore(f));
}

// T9815b: .dead-api-guard-ignore in the folder the guard runs from (the repo root for the hook): one path or glob per line,
// gitignore-style (# comments, * and **, a leading / anchors at the root, a trailing / means a folder). For files that name
// dead APIs on purpose and cannot carry the inline ignore comment, such as JSON reference data.
export const IGNORE_FILE = ".dead-api-guard-ignore";
export function loadIgnore(root = process.cwd()) {
  let text;
  try { text = fs.readFileSync(path.join(root, IGNORE_FILE), "utf8"); } catch { return null; }
  const res = [];
  for (let line of text.split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith("#")) continue;
    const anchored = line.startsWith("/") || line.replace(/\/$/, "").includes("/");
    const dir = line.endsWith("/");
    const body = line.replace(/^\//, "").replace(/\/$/, "").replace(/[.+^${}()|[\]\\]/g, (c) => "\\" + c)
      .replace(/\*\*\/?/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]").replace(/\u0000/g, ".*");
    res.push(new RegExp((anchored ? "^" : "(^|/)") + body + (dir ? "/" : "(/|$)")));
  }
  if (!res.length) return null;
  return (file) => {
    const rel = path.relative(root, path.resolve(root, file)).replace(/\\/g, "/");
    return !rel.startsWith("../") && res.some((re) => re.test(rel));
  };
}

export function scanFiles(files, opts = {}) {
  const registry = opts.registry || loadRegistry();
  const ignore = opts.ignore === undefined ? loadIgnore() : opts.ignore;
  const out = [];
  for (const f of files) {
    if (skipFile(f, ignore)) continue;
    let st;
    try { st = fs.statSync(f); } catch { continue; }
    if (!st.isFile() || st.size > MAX_BYTES) continue;
    const buf = fs.readFileSync(f);
    if (buf.includes(0)) continue; // binary
    out.push(...scanText(buf.toString("utf8"), { file: f.replace(/\\/g, "/"), registry, today: opts.today }));
  }
  return out;
}

const git = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

// The lines a commit adds: parse `git diff --cached -U0`, then scan each staged file's staged content (so a URL built
// from a variable a few lines up is still found) and keep only findings on added lines.
export function scanStaged({ cwd = process.cwd(), registry = loadRegistry(), today } = {}) {
  const diff = git(["diff", "--cached", "-U0", "--no-color", "--no-ext-diff", "--diff-filter=ACMR"], cwd);
  const added = new Map();
  let cur = null;
  for (const l of diff.split("\n")) {
    if (l.startsWith("+++ ")) {
      const p = l.slice(4).trim();
      cur = p === "/dev/null" ? null : p.replace(/^b\//, "");
      if (cur && !added.has(cur)) added.set(cur, new Set());
      continue;
    }
    const h = cur && /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (h) {
      const start = Number(h[1]), n = h[2] === undefined ? 1 : Number(h[2]);
      for (let i = 0; i < n; i++) added.get(cur).add(start + i);
    }
  }
  const ignore = loadIgnore(cwd);
  const out = [];
  for (const [file, lines] of added) {
    if (!lines.size || skipFile(file, ignore)) continue;
    let text;
    try { text = git(["show", ":" + file], cwd); } catch { continue; }
    if (text.length > MAX_BYTES || text.includes("\u0000")) continue;
    out.push(...scanText(text, { file, onlyLines: lines, registry, today }));
  }
  return out;
}

export function formatFindings(findings, { strict = false } = {}) {
  if (!findings.length) return "Dead-API Guard: no calls to dead or retired APIs found.";
  const blocks = findings.filter((f) => f.severity === "block" || strict).length;
  const head = blocks
    ? `Dead-API Guard: ${findings.length} call${findings.length === 1 ? "" : "s"} to dead or retired APIs (commit blocked).`
    : `Dead-API Guard: ${findings.length} call${findings.length === 1 ? "" : "s"} to APIs with an announced end or a change (warning only).`;
  const lines = [head, ""];
  for (const f of findings) {
    lines.push(`  ${f.file}:${f.line}  ${f.name}${f.endpoint ? ", " + f.endpoint : ""}  [${f.severity === "block" || strict ? "BLOCK" : "WARN"}]`);
    lines.push(`    ${f.statusLine}${f.source ? ` Source: ${f.source.url}${f.source.read_on ? " (read " + longDate(f.source.read_on) + ")" : ""}` : ""}`);
    lines.push(`    ${f.replacement ? "Replacement: " + f.replacement : "No replacement is named in the source."}`);
    lines.push(`    Details: ${f.details}`);
    lines.push(`    Found: ${f.match}`);
  }
  lines.push("");
  lines.push('To keep a line on purpose, add the comment "dead-api-guard: ignore" on that line.');
  return lines.join("\n");
}

export const shouldFail = (findings, { strict = false } = {}) => findings.some((f) => strict || f.severity === "block");
