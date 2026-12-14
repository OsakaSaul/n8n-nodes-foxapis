# Layoff watch for recruiters → Airtable pipeline

**Description:** Every Monday, collect the new state layoff (WARN) notices in the states you hire in, group them by employer, add the company record and keep one row per employer in an Airtable pipeline. A weekly digest is saved as a Gmail draft, ready to forward to your recruiting team.

**Use case:** Recruiters, staffing agencies and talent teams. A WARN notice is filed weeks before the layoff takes effect, so it tells you which employers are about to release people, where and when. This turns the notices into a pipeline of employers to work, with every site, the jobs affected and the first separation date in one row.

File: [`workflow.json`](workflow.json) (18 nodes: 13 working + 5 sticky notes).

## How it works

1. **Schedule** (Mondays 8:00) or **Run now** → **Settings**.
2. **Build the searches**: one per state, each with its own place in the feed.
3. **FoxAPIs: List new layoff notices** (WARN only, *After = auto*): only notices new since the last run. A quiet week costs nothing.
4. **Group by employer**: one record per company (name variants such as "Inc.", "LLC" and site names in brackets are merged), total jobs, every site, earliest separation date, links to every notice. A failed state search is remembered and named in the digest.
5. Loop, one employer at a time:
   - **FoxAPIs: Look up the company** (Private Raise → Get Company Record): SEC filer number, last Form D raise and patent count when held. No record = not charged.
   - **Pipeline record** → **Airtable: Add to the pipeline**, an upsert on **Employer key**, so an employer never appears twice.
6. **Write the weekly digest** (HTML table, biggest employer first) → **Gmail: Save as a draft**. Nothing is sent.

## Setup

1. Self-hosted n8n: install the community node **n8n-nodes-foxapis** (0.2.5 or later) under Settings → Community nodes.
2. Credentials:
   - **FoxAPIs**: free key, no card: https://foxapis.com/trial
   - **Airtable**: a personal access token with `data.records:read` and `data.records:write` on the base
   - **Gmail** (OAuth2)
3. In Airtable make a table with these fields (text unless noted): **Employer key**, Employer, Jobs affected (number), Notices (number), States, Sites, First separation date, Latest notice date, Notice links (long text), SEC CIK, Last Form D raise, Patents, Company lookup, Stage, Added on. Add your own columns (owner, roles, notes) freely.
4. Fill in **Settings**: `states` (two letters, comma separated), `min_jobs`, `max_companies` (employers per week), `cursor_label`, `airtable_table_url` (open the table and copy the address) and `digest_to`.
5. Click **Run now**. The first run returns up to 3 recent notices per state free; after that only new ones.

## Cost per run

| Step | Credits |
|---|---|
| FoxAPIs layoff list | 10 per 10 rows returned, per state; 0 in a quiet week |
| FoxAPIs company record | 10 per employer with a record; 0 when none is held |

With 3 states and the default cap of 15 employers, a busy week is at most about 30 + 150 credits. Credit prices: https://foxapis.com/pricing.

## For the n8n creator portal

- **Title:** Layoff watch for recruiters: WARN notices by employer to an Airtable pipeline with a weekly Gmail digest
- **Categories:** HR, Recruiting (also fits Sales)
- **Tags:** recruiting, sourcing, WARN notices, layoffs, layoff alerts, talent pipeline, Airtable, Gmail, weekly digest, staffing
- **Nodes:** FoxAPIs (community), Schedule Trigger, Manual Trigger, Set, Code, If, Loop Over Items, Airtable, Gmail, Sticky Note
- **Disclaimer line:** WARN notices are filed by employers with the state; job counts and dates are as filed. Notices list sites, not job titles.

## Tested

n8n 2.49.9 (self-hosted, throwaway instance), n8n-nodes-foxapis 0.2.5 from npm. FoxAPIs calls were live (real notices and company records). Airtable and Gmail were same-named stand-ins returning the shape of the real answers. Paths run: new notices grouped and enriched, a repeat week with nothing new, and a bad key (both state searches named as "check not run" in the digest).
