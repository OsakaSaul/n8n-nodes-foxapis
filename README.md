# n8n-nodes-foxapis

FoxAPIs community node for n8n. Get new private raises (Form D), state layoff notices and executive changes, run checks on vendors, nonprofits, federal contractors and people, and find work emails, from your own workflows.

Same credits as calling FoxAPIs directly. A search that finds nothing is not charged. Prices: https://foxapis.com/pricing

## Install

In n8n: Settings, Community Nodes, Install, `n8n-nodes-foxapis`.

## Key

Get a free key at https://foxapis.com/trial/ and paste it into the FoxAPIs API credential.

## FoxAPIs Company Data operations

- Check a Federal Contractor, Check a Nonprofit, Check a Person's Claims, Check a Vendor, Check AI Access
- Compare Candidates, Compare Candidates in Bulk, Compare People, Evaluate a Candidate, Get a Dossier, Enrich a Person
- Find a Work Email, Who Holds a Public Company
- List Form D Raises, List Layoff Records, Get Executive Changes
- Free: find Form D filings by company name; find state WARN layoff notices by employer name
- Get a Job Result

## Long checks

Dossiers, candidate evaluations and some other checks answer with a `job_id`. Read it with **Get a Job Result** (free). Do not run the check again to get the result: that starts and bills a new one.

## New records only

On the three list operations, set **After** to `auto` and give each workflow its own **Consumer** name. The first run returns up to 3 recent rows free; later runs return only new ones.

## People and company checks

FoxAPIs proprietary research. Not intended to be the sole basis for hiring, credit or tenancy decisions.

Support: hello@foxapis.com

---

Part of the Fox family, made by one developer: [FoxAPIs](https://foxapis.com), [FoxPlug](https://foxplug.com), [GetFoxChat](https://getfoxchat.com) and [MentionFox](https://mentionfox.com). Every product is listed at https://github.com/OsakaSaul/OsakaSaul .
