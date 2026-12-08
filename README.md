# n8n-nodes-foxapis

FoxAPIs community node for n8n. Get new private raises (Form D), state layoff notices and executive changes, run checks on vendors, nonprofits, federal contractors and people, and find work emails, from your own workflows.

Same credits as calling FoxAPIs directly. A search that finds nothing is not charged. Prices: https://foxapis.com/pricing

## Install

In n8n: Settings, Community Nodes, Install, `n8n-nodes-foxapis`.

## Key

Get a free key at https://foxapis.com/trial/ and paste it into the FoxAPIs API credential.

## FoxAPIs Company Data operations

Every operation calls the FoxAPIs REST API (https://api.foxapis.com) with the key in your FoxAPIs API credential. Both nodes can be used as tools by the AI Agent node.

- Private Raise: List (Form D filings), Get Company Record (a company found by name, with its Form D raises)
- Layoff: List (state WARN notices and SEC 8-K filings), Search WARN Notices by Employer
- Executive Change: Search
- Organization: Check as a Vendor, Check as a Nonprofit, Check as a Federal Contractor, Get Holders (of a US public company)
- Person: Enrich, Find Work Email, Check Claims, Get Dossier, Compare
- Candidate: Evaluate, Compare, Compare in Bulk
- Web Page: Check AI Access
- Job: Get Result

Workflows saved with 0.2.3 or earlier keep their single operation list (node version 1) and run unchanged. The two searches that were free in 0.2.3 now use the keyed REST API and are charged like any other call: the Form D search per company record returned, the WARN search per 10 rows returned; nothing when nothing is found.

## Long checks

Dossiers, candidate evaluations and some other checks answer with a `job_id`. Read it with **Job, Get Result** (free). Do not run the check again to get the result: that starts and bills a new one.

## New records only

On the three list operations, set **After** to `auto` and give each workflow its own **Consumer** name. The first run returns up to 3 recent rows free; later runs return only new ones.

## People and company checks

FoxAPIs proprietary research. Not intended to be the sole basis for hiring, credit or tenancy decisions.

Support: hello@foxapis.com

---

Part of the Fox family, made by one developer: [FoxAPIs](https://foxapis.com), [FoxPlug](https://foxplug.com), [GetFoxChat](https://getfoxchat.com) and [MentionFox](https://mentionfox.com). Every product is listed at https://github.com/OsakaSaul/OsakaSaul .
