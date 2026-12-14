# New funding → qualified sales lead

**Description:** Every weekday, find companies that just filed a Form D with the SEC for a private raise, read the decision makers from the filing, find their work email in MentionFox and save an AI-written first email as a Gmail draft. Each lead is logged in Google Sheets and a summary goes to Slack, so a seller starts the day with drafts to review, not a list to research.

**Use case:** Sales and business development teams selling to newly funded companies (agencies, recruiters, SaaS, banking, insurance, office and HR services). A company that has just raised has new budget and a reason to buy. This finds it the day the filing appears, picks the person who signs, and writes the opener from the filing facts. You review and send.

File: [`workflow.json`](workflow.json) (30 nodes: 24 working + 6 sticky notes).

## How it works

1. **Schedule** (weekdays 8:00) or **Run now** → **Settings**.
2. **FoxAPIs: List new Form D raises** with *After = auto*: only filings new since the last run. A day with no new filing costs nothing.
3. **Keep raises that fit**: your states, Form D industry groups and smallest raise, amendments dropped, biggest first, capped per run.
4. **Google Sheets: Read leads already saved** → skip any raise already logged (matched on the Form D accession number). If the sheet cannot be read, nothing goes on, so a lead is never written twice.
5. Loop, one raise at a time:
   - **HTTP Request: Read the Form D filing** from sec.gov (free). The filing lists the company's executive officers and directors.
   - **Pick the decision makers**: CEO, founder or president first, then other officers, then directors. Promoters (brokers, placement agents) are never picked.
   - **MentionFox: Find contact details** (Person → Enrich) for each one.
   - **Choose who to write to**: the first person found with an email. A name that fits several people is never guessed: it is listed for you to pick in MentionFox (and is not charged).
   - **Basic LLM Chain + Chat model: Write the first email** from the filing facts only, then **Gmail: Save as a draft**. Nothing is sent.
   - **Lead row** → **Google Sheets: Save the lead** (with the draft ID, or the reason there is none).
6. **Write the summary** → **Slack**: one line per raise, and every step that did not run.

Every outside call continues on error and shows up as "check not run" in the sheet and in Slack. A failure never looks like a clean result.

## Setup

1. Self-hosted n8n: install the community nodes **n8n-nodes-foxapis** (0.2.5 or later) and **n8n-nodes-mentionfox** (0.3.2 or later) under Settings → Community nodes.
2. Credentials (each node shows a placeholder until you pick yours):
   - **FoxAPIs**: free key, no card: https://foxapis.com/trial
   - **MentionFox**: API key from your MentionFox account (https://mentionfox.com)
   - **Google Sheets** and **Gmail** (OAuth2)
   - **Slack**
   - **Chat model**: OpenAI is wired in; swap the "Chat model" node for any chat model node you use.
3. Make a Google Sheet with a tab named **Leads** and this header row:
   `accession, company, state, industry, amount_sold_usd, filed, contact_name, contact_title, contact_email, status, gmail_draft_id, filing_link, added_on`
4. Fill in **Settings**:
   | Field | What to put |
   |---|---|
   | `states` | Two-letter states, comma separated. Empty = all |
   | `industries` | Form D industry groups, exact words, e.g. `Other Technology, Biotechnology, Other Health Care`. Empty = all |
   | `min_raise_usd` | Smallest amount sold so far |
   | `first_time_only` | Only companies filing their first Form D |
   | `max_leads_per_run`, `people_per_raise` | Caps on spend |
   | `cursor_label` | A name for this workflow's place in the feed; change it to start over |
   | `sec_user_agent` | Your company name and an email. The SEC asks every automated reader for one |
   | `what_you_sell`, `your_name` | Used in the email |
   | `sheet_url`, `sheet_tab`, `slack_channel_id` | Where results go |
5. Click **Run now**. The first run returns up to 3 recent filings free; after that only new ones.

## Cost per run

| Step | Credits |
|---|---|
| FoxAPIs Form D list | 10 per 10 rows returned (a started 10 counts); 0 on a day with no new filing |
| MentionFox contact lookup | 5 per person found; 0 when the name fits several people or nobody |
| SEC filing | free |

With the defaults (5 leads, 2 people each) a busy day is at most 10 + 50 credits. Credit prices: https://foxapis.com/pricing and https://mentionfox.com/pricing.

## For the n8n creator portal

- **Title:** New funding → qualified sales lead: SEC Form D raises to Gmail drafts with MentionFox and FoxAPIs
- **Categories:** Sales, Lead Generation (also fits AI and Marketing)
- **Tags:** sales prospecting, lead generation, funding alerts, Form D, SEC filings, startup funding, Gmail drafts, Google Sheets, Slack, AI email
- **Nodes:** FoxAPIs (community), MentionFox (community), Schedule Trigger, Manual Trigger, Set, Code, If, Loop Over Items, HTTP Request, Basic LLM Chain, OpenAI Chat Model, Gmail, Google Sheets, Slack, Sticky Note
- **Disclaimer line:** Form D amounts are as filed with the SEC and can be estimates. Emails are saved as drafts for a person to review; nothing is sent.

## Tested

n8n 2.49.9 (self-hosted, throwaway instance), n8n-nodes-foxapis 0.2.5 and n8n-nodes-mentionfox 0.3.2 from npm. FoxAPIs and sec.gov calls were live. Google Sheets, Gmail, Slack, MentionFox and the chat model were same-named stand-ins returning the shape of the real answers. Paths run: new raises with a contact found, a repeat run with nothing new, a name that fits several people, a filing that could not be read, and a sheet save that failed.
