# Vendor risk monitor

**Description:** Every day, check each vendor in a Google Sheet for dated warning signs in public records and for shutdown, end-date or move notices on its API, then score it block, review, check not run or clean. You hear about it only when something changed, in Slack and as a Gmail draft.

**Use case:** Procurement, security, finance and engineering teams that depend on outside vendors and APIs. A vendor's layoffs, a long funding gap, executive departures, an acquisition, a silent changelog or a shutdown notice are early signs to plan a replacement. This watches the whole list every day and stays quiet until one of them changes.

File: [`workflow.json`](workflow.json) (23 nodes: 18 working + 5 sticky notes).

## How it works

1. **Schedule** (daily 7:00) or **Run now** → **Settings**.
2. **HTTP Request: Read the API shutdown list** (free, public): https://watch.scriptsold.com/registry.json, the API shutdowns, end dates and moves, each with the vendor's own notice as source.
3. **Google Sheets: Read the vendor list** → **Clean the vendor list** (one row per domain, website addresses cut to the domain). An unreadable tab posts a setup note in Slack; it is never treated as an empty list.
4. Loop, one vendor at a time:
   - **FoxAPIs: Check vendor risk** (Organization → Check as a Vendor), by domain, with the name and the SEC CIK when given: five dated warning signs from public records (layoffs, funding gap, executive departures, acquisition, changelog silence).
   - **Score this vendor** with fixed rules, no model:
     - **block**: the API is on the shutdown list as ended, or warning signs ≥ `block_at_warning_signs`
     - **check not run**: a call or the shutdown list failed (never read as clean)
     - **review**: a shutdown is scheduled or the API moved, warning signs ≥ `review_at_warning_signs`, or the company could not be confirmed from the domain
     - **clean**: none of the above
5. **Google Sheets: Read last scores** → **Find what changed** (level, warning-sign count or shutdown notice) → **Save today's scores** (append or update on `domain`).
6. **Write the alert** only when something changed → **Slack** and **Gmail: Save as a draft**. A quiet day sends nothing.

## Setup

1. Self-hosted n8n: install the community node **n8n-nodes-foxapis** (0.2.5 or later) under Settings → Community nodes.
2. Credentials:
   - **FoxAPIs**: free key, no card: https://foxapis.com/trial
   - **Google Sheets** and **Gmail** (OAuth2)
   - **Slack**
3. Make a Google Sheet with two tabs:
   - **Vendors**: `vendor, domain, cik` (cik is optional: add the SEC CIK when the alert asks for it; it lists the choices)
   - **Scores**: `domain, vendor, level, warning_signs, shutdown, reasons, links, fingerprint, checked_on, previous_level, changed, last_scores_unread`
4. Fill in **Settings**: `sheet_url`, `vendors_tab`, `scores_tab`, `max_vendors`, `review_at_warning_signs`, `block_at_warning_signs`, `slack_channel_id`, `alert_email`.
5. Click **Run now**. The first run saves a baseline and alerts only on vendors that are not clean.

## Cost per run

| Step | Credits |
|---|---|
| FoxAPIs vendor risk | 10 per vendor; 0 when no company matches or it cannot be confirmed |
| API shutdown list | free |

20 vendors checked daily is at most 200 credits a day; run it weekly to spend a seventh of that. Credit prices: https://foxapis.com/pricing.

## For the n8n creator portal

- **Title:** Vendor risk monitor: daily warning signs and API shutdown notices with alerts on change
- **Categories:** IT Ops, Finance (also fits Engineering and Other)
- **Tags:** vendor risk, third-party risk, supplier monitoring, procurement, API deprecation, API shutdown, due diligence, Google Sheets, Slack, alerts
- **Nodes:** FoxAPIs (community), Schedule Trigger, Manual Trigger, Set, HTTP Request, Google Sheets, Code, If, Loop Over Items, Slack, Gmail, Sticky Note
- **Disclaimer line:** Warning signs come from public records and the vendors' own notices. A warning sign is a reason to look, not a verdict.

## Tested

n8n 2.49.9 (self-hosted, throwaway instance), n8n-nodes-foxapis 0.2.5 from npm. FoxAPIs and the shutdown list were live: Intel → review (layoff notices), Twilio by domain → review (the company could not be confirmed from the domain alone, not charged), Proxycurl → block (shut down 2025-07-04). Google Sheets, Slack and Gmail were same-named stand-ins. Paths run: first run (baseline alert), a repeat with no change (no alert), a bad key ("check not run" alerted for 2 vendors), and an unreadable vendor tab (setup note).
