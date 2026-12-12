// watch.mjs v0.1 (T9812, 2026-12-11): Vendor Death Watch. For each vendor (a website domain) a codebase depends on,
// list the dated, sourced signs on record that it may be going away. Signals, not a forecast: nothing here predicts a
// shutdown or says a vendor is dying, and a vendor with no sign is "no sign found", never "safe".
//
// Two kinds of signs:
//   1 The dead-API registry (data/dead-apis.json, no network): APIs of this vendor that shut down, have an announced end
//     date, or were moved or restricted, each with the source it was read from.
//   2 FoxAPIs vendor_risk (optional, network, needs the user's own FOXAPIS_KEY, 1 credit per company answered): five
//     checks on the company behind the domain (layoffs, time since a fundraising filing, executive departures, being
//     acquired, quiet product updates), each with its date and record. A domain that fits more than one company, or one
//     that cannot be matched without guessing, is never picked for the user: the candidates are returned and the user
//     runs it again with --cik.
import fs from "node:fs";
import { describe, loadRegistry, HUB } from "./guard.mjs";

export const VENDOR_RISK_URL = (process.env.FOXAPIS_API_URL || "https://api.foxapis.com").replace(/\/$/, "") + "/v1/vendor_risk";
export const NOTE = "Signals, not a forecast: each sign is a dated public record. It does not predict a shutdown, and no sign found is not proof a vendor is safe.";

// Two-label public suffixes we meet in API hosts; anything else uses the last two labels.
const TWO_LABEL = new Set(["co.uk", "com.au", "co.jp", "com.br", "co.in", "co.nz", "com.sg", "co.za", "com.cn"]);
// Domains that belong to the same company, so a search for either finds the other's notices. Ownership facts only.
const SAME_COMPANY = { "googleapis.com": "google.com", "googleblog.com": "google.com", "youtube.com": "google.com", "github.blog": "github.com", "twitter.com": "x.com", "facebook.com": "meta.com", "instagram.com": "meta.com", "fb.com": "meta.com" };
// Sources that report on a vendor rather than speak for it: their domain is not the vendor's.
const NEWS = new Set(["thenextweb.com", "securityweek.com", "computerworld.com", "techcrunch.com", "theverge.com", "zdnet.com", "arstechnica.com"]);

export function registrable(hostOrUrl) {
  let h = String(hostOrUrl || "").trim().toLowerCase();
  if (!h) return "";
  try { if (/^[a-z]+:\/\//.test(h)) h = new URL(h).hostname; } catch { return ""; }
  h = h.replace(/^\*\./, "").replace(/:\d+$/, "").replace(/\.$/, "");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(h)) return "";
  const p = h.split(".");
  const two = p.slice(-2).join(".");
  const base = TWO_LABEL.has(two) && p.length >= 3 ? p.slice(-3).join(".") : two;
  return SAME_COMPANY[base] || base;
}

// The vendor domains an entry belongs to: the domains of the API hosts it was called on, and the domain of its source
// unless that source is a news site.
export function vendorDomains(api) {
  const out = new Set();
  for (const h of api.hosts || []) { const d = registrable(h); if (d) out.add(d); }
  const src = api.source && api.source.url ? registrable(api.source.url) : "";
  if (src && !NEWS.has(src)) out.add(src);
  return [...out];
}

// Vendor domains named in code: every http(s) URL host, minus local, example and documentation hosts.
const SKIP_DOMAIN = /^(localhost|example\.(com|org|net)|w3\.org|schema\.org|xmlns\.com|mozilla\.org|json-schema\.org|npmjs\.(com|org)|unpkg\.com|jsdelivr\.net|githubusercontent\.com)$/;
export function vendorsInText(text) {
  const counts = new Map();
  for (const m of String(text).matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})(?=[:/"'`\s?#)]|$)/gi)) {
    const d = registrable(m[1]);
    if (!d || SKIP_DOMAIN.test(d)) continue;
    counts.set(d, (counts.get(d) || 0) + 1);
  }
  return counts;
}
export function vendorsInFiles(files) {
  const total = new Map();
  for (const f of files) {
    let t;
    try { const st = fs.statSync(f); if (st.size > 1024 * 1024) continue; t = fs.readFileSync(f, "utf8"); } catch { continue; }
    for (const [d, n] of vendorsInText(t)) total.set(d, (total.get(d) || 0) + n);
  }
  return [...total.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([domain, mentions]) => ({ domain, mentions }));
}

// Sign 1: the registry. An API of this vendor that YOUR CODE CALLS (calledIds, from the guard's own scan) and that shut
// down or has an announced end date is a sign. A big vendor retiring products your code does not call is context, not a
// sign of the vendor going away: those entries are listed as "on record" and never counted. Moved or restricted is a change.
export function registrySigns(domain, { registry = loadRegistry(), today, calledIds = null } = {}) {
  const d = registrable(domain);
  return registry.all.filter((a) => vendorDomains(a).includes(d)).map((a) => {
    const x = describe(a, today);
    const called = !!(calledIds && calledIds.has(a.id));
    return { kind: "registry", called, sign: called && a.status !== "moved", id: x.id, what: `${x.name}: ${x.statusLine}`, source: x.source, replacement: x.replacement, details: x.details };
  }).sort((a, b) => Number(b.called) - Number(a.called) || Number(b.sign) - Number(a.sign) || a.what.localeCompare(b.what));
}

const CHECK_LABEL = { layoffs: "Layoffs", funding_gap: "Time since a fundraising filing", executive_departures: "Executive departures", acquisition: "Being acquired", changelog_silence: "Quiet product updates" };
const pickUrl = (s) => [s.url, s.source_url, s.link, s.record_url, s.filing_url].find((u) => typeof u === "string" && /^https:\/\//.test(u)) || null;
const pickDate = (s) => [s.date, s.filed_at, s.notice_date, s.event_date, s.as_of].find((v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) || null;

// Sign 2: FoxAPIs vendor_risk. Returns { state: "checked" | "choose" | "skipped" | "error", ... }. fetchImpl is for tests.
export async function vendorRisk(domain, { cik = null, key = process.env.FOXAPIS_KEY, fetchImpl = globalThis.fetch, url = VENDOR_RISK_URL } = {}) {
  if (!key) return { state: "skipped", why: "Set FOXAPIS_KEY to add the five FoxAPIs vendor checks (1 credit per company answered; a free key: https://foxapis.com/trial)." };
  const body = cik ? { cik: Number(cik), domain } : { domain };
  let r, j;
  try {
    r = await fetchImpl(url, { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    j = await r.json();
  } catch (e) {
    return { state: "error", why: `The vendor check could not be reached (${String(e.message || e).slice(0, 120)}). Nothing was concluded.` };
  }
  if (j && j.needs_disambiguation) {
    return { state: "choose", why: "This domain is not matched to one company without guessing, so nothing was checked and nothing was charged. Pick the company and run again with --cik.", candidates: (j.candidates || []).map((c) => ({ name: c.name, cik: c.cik, descriptor: c.descriptor || "", link: c.link || null })) };
  }
  if (!r.ok || !j || !Array.isArray(j.checks)) {
    return { state: "error", why: `The vendor check answered ${r.status}${j && (j.message || j.error) ? ": " + String(j.message || j.error).slice(0, 160) : ""}. Nothing was concluded.` };
  }
  const signals = Array.isArray(j.signals) ? j.signals : [];
  const checks = j.checks.map((c) => ({
    kind: "vendor_risk", type: c.type, label: CHECK_LABEL[c.type] || String(c.type).replace(/_/g, " "),
    status: c.status, sign: c.status === "sign", why: c.why || "",
    records: signals.filter((s) => s && s.type === c.type).map((s) => ({ date: pickDate(s), url: pickUrl(s), text: String(s.quote || s.text || s.summary || s.why || "").slice(0, 300) })),
  }));
  return { state: "checked", company: j.identity ? { name: j.identity.sec_name || null, cik: j.identity.sec_cik || null, matched_by: j.identity.matched_by || null } : null,
    summary: j.summary || "", signs: checks.filter((c) => c.sign).length, run: Number(j.checks_run) || checks.filter((c) => c.status !== "not_checked").length, total: Number(j.checks_total) || checks.length, checks, as_of: j.as_of || null };
}

export async function watch(domains, { registry = loadRegistry(), today, deep = false, cik = null, key, fetchImpl, mentions = null, calledIds = null } = {}) {
  const out = [];
  for (const raw of domains) {
    const domain = registrable(raw);
    if (!domain) { out.push({ domain: String(raw), error: "Not a website domain." }); continue; }
    const reg = registrySigns(domain, { registry, today, calledIds });
    const risk = deep ? await vendorRisk(domain, { cik: domains.length === 1 ? cik : null, key, fetchImpl }) : null;
    const signs = reg.filter((x) => x.sign).length + (risk && risk.state === "checked" ? risk.signs : 0);
    out.push({ domain, mentions: mentions ? mentions.get(domain) || 0 : undefined, signs, registry: reg, vendor_risk: risk });
  }
  return out.sort((a, b) => (b.signs || 0) - (a.signs || 0) || String(a.domain).localeCompare(String(b.domain)));
}

export function formatWatch(rows, { showAll = false, calledOnly = true } = {}) {
  const L = ["Vendor Death Watch", NOTE, ""];
  for (const v of rows) {
    if (v.error) { L.push(`${v.domain}: ${v.error}`, ""); continue; }
    const head = v.signs ? `${v.signs} sign${v.signs === 1 ? "" : "s"} on record` : "No sign found in what was checked";
    L.push(`${v.domain}${v.mentions ? ` (named ${v.mentions} time${v.mentions === 1 ? "" : "s"} in your code)` : ""}: ${head}`);
    const called = v.registry.filter((x) => x.called), other = v.registry.filter((x) => !x.called);
    for (const x of called) {
      L.push(`  ${x.sign ? "SIGN" : "CHANGE"}  Your code calls ${x.what}`);
      if (x.source) L.push(`        Source: ${x.source.url} (read ${x.source.read_on})`);
      L.push(`        ${x.replacement ? "Replacement named in the source: " + x.replacement : "No replacement is named in the source."}`);
      L.push(`        Details: ${x.details}`);
    }
    if (other.length) {
      L.push(`  ON RECORD  ${other.length} API${other.length === 1 ? "" : "s"} of this vendor ended or changed${calledOnly ? " that this code does not call (not counted as signs)" : " (not counted as signs: name your code to check which ones it calls)"}:`);
      for (const x of showAll ? other : other.slice(0, 3)) L.push(`        ${x.what} ${x.source ? "Source: " + x.source.url + " (read " + x.source.read_on + ")" : ""}  ${x.details}`);
      if (!showAll && other.length > 3) L.push(`        and ${other.length - 3} more (--all lists them)`);
    }
    if (!v.registry.length) L.push("  The dead-API registry has no entry for this vendor.");
    const r = v.vendor_risk;
    if (r && r.state === "checked") {
      L.push(`  Company checks${r.company && r.company.name ? ` for ${r.company.name}${r.company.cik ? " (CIK " + r.company.cik + ")" : ""}` : ""}: ${r.signs} of ${r.total} show a sign, ${r.run} could be run${r.as_of ? " (as of " + String(r.as_of).slice(0, 10) + ")" : ""}.`);
      for (const c of r.checks) {
        L.push(`  ${c.sign ? "SIGN" : c.status === "not_checked" ? "NOT CHECKED" : "NO SIGN"}  ${c.label}: ${c.why}`);
        for (const rec of c.records) L.push(`        ${[rec.date, rec.text, rec.url].filter(Boolean).join("  ")}`);
      }
    } else if (r && r.state === "choose") {
      L.push(`  Company checks: ${r.why}`);
      for (const c of r.candidates) L.push(`        --cik ${c.cik}  ${c.name}${c.descriptor ? "  " + c.descriptor : ""}${c.link ? "  " + c.link : ""}`);
    } else if (r) L.push(`  Company checks: ${r.why}`);
    L.push("");
  }
  if (rows.length && rows.every((v) => !v.vendor_risk)) L.push("Company checks (layoffs, fundraising, executive departures, being acquired, quiet product updates): run again with --deep and FOXAPIS_KEY set.");
  L.push(`Every registry entry: ${HUB}`);
  return L.join("\n");
}
