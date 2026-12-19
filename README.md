# n8n-nodes-foxapis

FoxAPIs community node for n8n. In your own workflows you can get new private raises (Form D), layoff notices and executive changes, and run checks on vendors, nonprofits, federal contractors and people. It also finds work emails and searches investor, UK company and science records.

You pay the same credits as when you call FoxAPIs directly. A search that finds nothing is not charged. Prices: https://foxapis.com/pricing

## Install

In n8n, open Settings, Community Nodes, Install, and enter `n8n-nodes-foxapis`.

## Credential

1. Get a key at https://foxapis.com/trial.
2. In n8n, create a **FoxAPIs API** credential and paste the key into it.

Every operation calls the FoxAPIs REST API (https://api.foxapis.com) with that key. The AI Agent node can also use the node as a tool.

## The FoxAPIs node: resources and operations

| Resource | Operations |
| --- | --- |
| Candidate | Evaluate, Compare (2 to 10), Compare in Bulk (2 to 50) |
| Company | Search (UK company register), Get Profile (with persons of significant control) |
| Executive Change | Search (appointments and departures from Form 8-K Item 5.02 filings) |
| Investor | Search, Enrich Contact |
| Job | Get Result (of a long check, free) |
| Layoff | List (state WARN notices and 8-K Item 2.05 filings), Search WARN Notices by Employer |
| Organization | Check as a Vendor, Check as a Nonprofit, Check as a Federal Contractor, Get Holders (of a US public company) |
| Person | Enrich, Find Work Email, Check Claims, Get Dossier, Compare |
| Private Raise | List (Form D filings), Get Company Record (a company found by name, with its Form D raises) |
| Science & Registry | Search biomedical papers, preprints, clinical trials and drug and device regulatory records |
| Web Page | Check AI Access (whether AI assistants may read a page) |

Required fields are shown at the top of each operation. Everything optional is under **Filters**, **Options** or **Additional Fields**.

### Lists and searches: Return All and Limit

These operations have **Return All** and **Limit**:

- Private Raise, List
- Layoff, List
- Executive Change, Search
- Investor, Search
- Company, Search

How they work:

- Turn **Return All** off and set **Limit** to get that many rows (default 50).
- Turn **Return All** on to get every matching row. The node follows the pages for you.
- Lists are charged per row returned, so a Limit also limits the cost.

### Organization: Identify By

**Check as a Vendor**, **Get Holders** and **Check as a Nonprofit** start with **Identify By**: choose the identifier you have (domain, company name, CIK, ticker, EIN or name), then fill in that one field. For the most vendor checks, add the other identifiers under Additional Fields.

### Long checks

Dossiers, candidate evaluations and federal contractor checks can answer with a `job_id`. Read it with **Job, Get Result**, which is free. Do not run the check again to get the result, because that starts and bills a new one.

### New records only

On the three list operations, add **After** under Filters and set it to `auto`. Give each workflow its own **Consumer** name.

- The first run returns up to 3 recent rows free.
- Later runs return only new rows.
- A run that finds nothing new costs nothing.
- With After set, each run makes one request.

## Example

A daily digest of new private raises in California:

1. Add a **Schedule Trigger** set to every day.
2. Add the **FoxAPIs** node:
   - Resource: Private Raise
   - Operation: List
   - Return All: off
   - Limit: 50
   - Filters: State `CA`, After `auto`, Consumer `ca-raises`
3. Send each row (company, amounts, filing date and source link) to Slack, email or a sheet.

## Changelog

### 0.2.7

- Person -> Compare People and Candidate -> Compare Candidates / Bulk Compare Candidates: new **Picked People** under Additional Fields. When a name could be more than one person, the answer comes back as data with status needs_disambiguation and the candidates for each name (nothing is charged). Add a pick (the name as typed and the candidate_id chosen) and run again; the pick is sent with that name only.

### 0.2.6

- Company -> Search: **Name Prefix** moved into Additional Filters. Investor -> Search: **Query** moved into Additional Filters (optional fields belong in a collection). Workflows that set them: open the node and add the field under Additional Filters.

### 0.2.5

- **Breaking:** the **FoxAPIs Company Data** node is merged into the **FoxAPIs** node, and the old node is removed.
  - Workflows that use FoxAPIs Company Data show it as an unknown node after the update.
  - To fix one, replace it with the FoxAPIs node and pick the same resource and operation (names in the table above).
- Workflows that use the FoxAPIs node (Investor, Company, Science & Registry) keep running.
- Page, Page Size and Cursor fields are replaced by Return All and Limit.
- Optional fields moved into Filters, Options or Additional Fields.
- Organization checks start with Identify By.

### 0.2.4

- Every operation uses the FoxAPIs REST API.
- Operations are grouped by resource.
- The node can be used as an AI tool.

## People and company checks

FoxAPIs proprietary research. Not intended to be the sole basis for hiring, credit or tenancy decisions.

Support: hello@foxapis.com

---

Part of the Fox family, made by one developer: [FoxAPIs](https://foxapis.com), [FoxPlug](https://foxplug.com), [GetFoxChat](https://getfoxchat.com) and [MentionFox](https://mentionfox.com). Every product is listed at https://github.com/OsakaSaul/OsakaSaul .
