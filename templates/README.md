# n8n workflow templates

Ready-to-import workflows that use this node (and, for the first, the MentionFox node). Each folder holds `workflow.json` (import with **Workflows → Import from File**) and a README with setup, cost per run and the listing text for the n8n creator portal. Self-hosted n8n only, because they use community nodes.

| Template | What it does | Nodes |
|---|---|---|
| [New funding → qualified sales lead](new-funding-to-sales-lead/) | Form D raises → decision makers from the SEC filing → MentionFox contact → AI first email as a Gmail draft → Google Sheets log → Slack summary | 24 working |
| [Layoff watch for recruiters → Airtable pipeline](layoff-watch-airtable-pipeline/) | WARN notices for your states → grouped by employer → company record → Airtable upsert → weekly digest as a Gmail draft | 13 working |
| [Vendor risk monitor](vendor-risk-monitor/) | Vendor list in Google Sheets → vendor risk warning signs + API shutdown notices → score → alert on change only (Slack + Gmail draft) | 18 working |

Nothing in these workflows sends an email: every email is saved as a Gmail draft for a person to review. Every outside call continues on error and is reported as "check not run", never as a clean result. Credit prices: https://foxapis.com/pricing.

These files are not part of the npm package (it ships `dist` only).
