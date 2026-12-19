import {
	IDataObject,
	IExecuteFunctions,
	INode,
	INodeExecutionData,
	INodeProperties,
	INodeType,
	INodeTypeDescription,
	NodeApiError,
	NodeConnectionTypes,
	NodeOperationError,
} from 'n8n-workflow';
import type { JsonObject } from 'n8n-workflow';

import { foxApisRequest } from './GenericFunctions';

/**
 * FoxAPIs: one node for the whole FoxAPIs REST API (https://api.foxapis.com, key from the FoxAPIs API credential).
 *
 * 0.2.5 merged the former "FoxAPIs Company Data" node into this one. The Investor, Company and Science & Registry
 * parameters keep their names and defaults, so workflows saved with this node keep running.
 */

const DISCLAIMER =
	'FoxAPIs proprietary research. Not intended to be the sole basis for hiring, credit or tenancy decisions.';

/** Largest rows per request each list route accepts. */
const MAX_LIST_ROWS = 500;
const MAX_EXEC_PAGE_SIZE = 25;
const MAX_EXEC_PAGE = 200;
const MAX_SEARCH_PAGE_SIZE = 100;

// ── helpers ──

function buildQuery(params: IDataObject): string {
	const parts: string[] = [];
	for (const [k, v] of Object.entries(params)) {
		if (v === undefined || v === null || v === '') continue;
		parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
	}
	return parts.length ? `?${parts.join('&')}` : '';
}

/** Drops empty strings, so an added but empty field is not sent. */
function clean(obj: IDataObject): IDataObject {
	const out: IDataObject = {};
	for (const [k, v] of Object.entries(obj)) {
		if (v === undefined || v === null || v === '') continue;
		out[k] = typeof v === 'string' ? v.trim() : v;
	}
	return out;
}

/** Names separated by commas, semicolons or new lines. */
const splitNames = (value: string): string[] =>
	value
		.split(/[,;\n]+/)
		.map((n) => n.trim())
		.filter((n) => n !== '');

/** Turns the typed name lists into the shapes the comparison routes take. Throws before any call when too few or too many. */
export function comparisonBody(
	node: INode,
	operation: string,
	key: 'subjects' | 'candidates',
	body: IDataObject,
	picks: Array<{ name?: string; candidateId?: string }> = [],
): IDataObject {
	// A pick from an earlier needs_disambiguation answer rides on the subject with the same name (case ignored).
	const picked = new Map<string, string>();
	for (const pk of picks) {
		const n = String(pk.name || '').trim().toLowerCase();
		const id = String(pk.candidateId || '').trim();
		if (n && id) picked.set(n, id);
	}
	const names: Array<{ name: string; candidate_id?: string }> = splitNames((body[key] as string) || '').map((name) => {
		const id = picked.get(name.toLowerCase());
		return id ? { name, candidate_id: id } : { name };
	});
	for (const n of picked.keys()) {
		if (!names.some((s) => s.name.toLowerCase() === n)) {
			throw new NodeOperationError(node, `The pick for "${n}" matches none of the names given. Nothing was sent.`);
		}
	}
	const most = operation === 'bulk_compare_candidates' ? 50 : 10;
	if (names.length < 2 || names.length > most) {
		throw new NodeOperationError(node, `Give 2 to ${most} names, separated by commas or new lines. Nothing was sent.`);
	}
	if (operation !== 'bulk_compare_candidates') return { ...body, [key]: names };
	const groups: Array<Array<{ name: string; candidate_id?: string }>> = [];
	for (let i = 0; i < names.length; i += 10) groups.push(names.slice(i, i + 10));
	const last = groups[groups.length - 1];
	if (last.length === 1) last.unshift(groups[groups.length - 2].pop() as { name: string; candidate_id?: string });
	const role = body.jobDescription ? { jobDescription: body.jobDescription } : {};
	return { sets: groups.map((subjects) => ({ subjects, ...role })) };
}

/**
 * The page size for a page-numbered route: the largest size up to `most` that divides the limit, so the last page
 * ends exactly at the limit and no row past it is returned (and charged).
 */
export function pageSizeFor(limit: number, most: number): number {
	if (limit <= most) return limit;
	for (let s = most; s > 1; s--) if (limit % s === 0) return s;
	return 1;
}

// ── field builders ──

const show = (resource: string, operation: string[]) => ({ show: { resource: [resource], operation } });

function returnAllAndLimit(resource: string, operation: string, hint: string): INodeProperties[] {
	return [
		{
			displayName: 'Return All',
			name: 'returnAll',
			type: 'boolean',
			default: false,
			description: 'Whether to return all results or only up to a given limit',
			displayOptions: show(resource, [operation]),
		},
		{
			displayName: 'Limit',
			name: 'limit',
			type: 'number',
			typeOptions: { minValue: 1 },
			default: 50,
			description: 'Max number of results to return',
			hint,
			displayOptions: { show: { resource: [resource], operation: [operation], returnAll: [false] } },
		},
	];
}

const AFTER = {
	displayName: 'After',
	name: 'after',
	type: 'string' as const,
	default: '',
	description:
		'Only records new since your last run. Set auto and FoxAPIs keeps your place: the first run returns up to 3 recent rows free. With After set, one request is made and Return All does not page.',
};
const CONSUMER = {
	displayName: 'Consumer',
	name: 'consumer',
	type: 'string' as const,
	default: '',
	description: 'Only with After = auto: a name for this workflow, so two workflows keep separate places',
};

function operationList(resource: string, options: INodeProperties['options'], dflt: string): INodeProperties {
	return {
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: [resource] } },
		options,
		default: dflt,
	};
}

export class FoxApis implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'FoxAPIs',
		name: 'foxApis',
		icon: { light: 'file:icons/foxapis.svg', dark: 'file:icons/foxapis.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description:
			'New private raises, layoffs and executive changes; company, organization and people checks; investor, company and science records',
		defaults: { name: 'FoxAPIs' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'foxApisApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Candidate', value: 'candidate' },
					{ name: 'Company', value: 'company' },
					{ name: 'Executive Change', value: 'executiveChange' },
					{ name: 'Investor', value: 'investor' },
					{ name: 'Job', value: 'job' },
					{ name: 'Layoff', value: 'layoff' },
					{ name: 'Organization', value: 'organization' },
					{ name: 'Person', value: 'person' },
					{ name: 'Private Raise', value: 'raise' },
					{ name: 'Science & Registry', value: 'science' },
					{ name: 'Web Page', value: 'webPage' },
				],
				// kept from 0.2.4: n8n does not save a parameter left at its default
				default: 'investor',
			},

			// ════════════ Operations ════════════
			operationList(
				'candidate',
				[
					{
						name: 'Compare',
						value: 'compare_candidates',
						description: 'Compare 2 to 10 candidates against a role, on sourced evidence. Charged per person summarised; nothing found is not charged. ' + DISCLAIMER,
						action: 'Compare candidates',
					},
					{
						name: 'Compare in Bulk',
						value: 'bulk_compare_candidates',
						description: 'Compare 2 to 50 candidates against a role. Charged per person summarised; nothing found is not charged. ' + DISCLAIMER,
						action: 'Compare candidates in bulk',
					},
					{
						name: 'Evaluate',
						value: 'evaluate_candidate',
						description: 'Evaluate one candidate against a role. Returns a job ID: read it with Job, Get Result. Nothing found is not charged. ' + DISCLAIMER,
						action: 'Evaluate a candidate',
					},
				],
				'evaluate_candidate',
			),
			operationList(
				'company',
				[
					{
						name: 'Get Profile',
						value: 'get',
						action: 'Get a company profile with control data',
						description: 'Get one UK company plus its persons of significant control',
					},
					{
						name: 'Search',
						value: 'search',
						action: 'Search the UK company register',
						description: 'Search UK companies by name prefix, number, status, country, or sector',
					},
				],
				'search',
			),
			operationList(
				'executiveChange',
				[
					{
						name: 'Search',
						value: 'get_executive_changes',
						description: 'Appointments and departures reported on SEC Form 8-K Item 5.02, one record per filing, newest first. 10 credits per record returned.',
						action: 'Search executive changes',
					},
				],
				'get_executive_changes',
			),
			operationList(
				'investor',
				[
					{
						name: 'Enrich Contact',
						value: 'enrich',
						action: 'Unlock a verified investor contact',
						description: 'Unlock the reachable verified contact for one investor (spends credits only on a hit)',
					},
					{
						name: 'Search',
						value: 'search',
						action: 'Search verified investors',
						description: 'Search verified investors by name, thesis, sector, stage, or region',
					},
				],
				'search',
			),
			operationList(
				'job',
				[
					{
						name: 'Get Result',
						value: 'get_job_result',
						description: 'Read the result of a long check by its job ID. Free.',
						action: 'Get a job result',
					},
				],
				'get_job_result',
			),
			operationList(
				'layoff',
				[
					{
						name: 'List',
						value: 'list_layoffs',
						description: 'US layoff records, newest first: state layoff (WARN) notices and SEC 8-K Item 2.05 filings, each with its date and source link. 10 credits per 10 rows returned (a started 10 counts).',
						action: 'List layoff records',
					},
					{
						name: 'Search WARN Notices by Employer',
						value: 'find_warn_notices',
						description: 'State layoff (WARN) notices filed under an employer name, newest first. 10 credits per 10 rows returned (a started 10 counts); nothing when no row is returned.',
						action: 'Search WARN notices by employer',
					},
				],
				'list_layoffs',
			),
			operationList(
				'organization',
				[
					{
						name: 'Check as a Federal Contractor',
						value: 'vet_federal_contractor',
						description: 'Check one US federal contractor against the official records. A long check returns a job ID: read it with Job, Get Result, never run it again. Nothing found is not charged. ' + DISCLAIMER,
						action: 'Check a federal contractor',
					},
					{
						name: 'Check as a Nonprofit',
						value: 'vet_nonprofit',
						description: 'Check one US tax-exempt organization by EIN or name. Nothing found is not charged. ' + DISCLAIMER,
						action: 'Check a nonprofit',
					},
					{
						name: 'Check as a Vendor',
						value: 'check_vendor_risk',
						description: 'Dated, sourced warning signs about the company behind a service: layoffs, time since the last Form D, executive departures, an acquisition, and silence on its public changelog. 10 credits. ' + DISCLAIMER,
						action: 'Check a vendor',
					},
					{
						name: 'Get Holders',
						value: 'get_ownership',
						description: 'Who holds a US public company, from its SEC filings. 10 credits.',
						action: 'Get who holds a public company',
					},
				],
				'check_vendor_risk',
			),
			operationList(
				'person',
				[
					{
						name: 'Check Claims',
						value: 'vet_person',
						description: 'Check what a person says about themselves against public registers, one verdict per claim. Charged per claim checked; nothing found is not charged. ' + DISCLAIMER,
						action: 'Check claims made by a person',
					},
					{
						name: 'Compare',
						value: 'compare_people',
						description: 'Rank 2 to 10 people side by side on sourced evidence. Charged per person summarised; nothing found is not charged. ' + DISCLAIMER,
						action: 'Compare people',
					},
					{
						name: 'Enrich',
						value: 'enrich_person',
						description: 'Resolve a person to verified contact details and identity from a name and company or a profile link. 25 credits.',
						action: 'Enrich a person',
					},
					{
						name: 'Find Work Email',
						value: 'find_email',
						description: 'Find the best email for a person at a company domain, with its check result: verified, risky or invalid. 10 credits, only when an email is found.',
						action: 'Find a work email',
					},
					{
						name: 'Get Dossier',
						value: 'get_dossier',
						description: 'A sourced research report on one person. A new report returns a job ID: read it with Job, Get Result, never run it again. Nothing found is not charged. ' + DISCLAIMER,
						action: 'Get a dossier',
					},
				],
				'find_email',
			),
			operationList(
				'raise',
				[
					{
						name: 'Get Company Record',
						value: 'find_form_d_filings',
						description: 'One company record found by name, with the SEC Form D raises held for it. Similar names can be different companies. 10 credits per record returned; nothing when there is no record.',
						action: 'Get a company record with its form d raises',
					},
					{
						name: 'List',
						value: 'list_form_d_raises',
						description: 'SEC Form D filings (private raises), newest first, each with the filed amounts and a source link. 10 credits per 10 rows returned (a started 10 counts).',
						action: 'List form d raises',
					},
				],
				'list_form_d_raises',
			),
			operationList(
				'science',
				[
					{ name: 'bioRxiv Preprints', value: 'biorxiv', action: 'Search preprints', description: 'Search recent preprints' },
					{
						name: 'Clinical Trials Search',
						value: 'clinicaltrials',
						action: 'Search clinical trials',
						description: 'Search clinical trials by condition, intervention, or sponsor',
					},
					{ name: 'FDA Approvals', value: 'fda', action: 'Search regulatory records', description: 'Search drug and device regulatory records' },
					{ name: 'PubMed Search', value: 'pubmed', action: 'Search biomedical papers', description: 'Search biomedical papers and abstracts' },
				],
				'pubmed',
			),
			operationList(
				'webPage',
				[
					{
						name: 'Check AI Access',
						value: 'check_ai_access',
						description: 'Whether AI assistants may read a web page. Nothing found is not charged.',
						action: 'Check AI access',
					},
				],
				'check_ai_access',
			),

			// ════════════ Candidate ════════════
			{
				displayName: 'Candidate Name',
				name: 'candidateName',
				type: 'string',
				default: '',
				required: true,
				displayOptions: show('candidate', ['evaluate_candidate']),
			},
			{
				displayName: 'Candidates',
				name: 'candidates',
				type: 'string',
				typeOptions: { rows: 4 },
				default: '',
				required: true,
				description: 'Names separated by commas or new lines',
				displayOptions: show('candidate', ['compare_candidates', 'bulk_compare_candidates']),
			},
			{
				displayName: 'Job Description',
				name: 'jobDescription',
				type: 'string',
				typeOptions: { rows: 4 },
				default: '',
				required: true,
				displayOptions: show('candidate', ['evaluate_candidate', 'compare_candidates', 'bulk_compare_candidates']),
			},
			{
				displayName: 'Additional Fields',
				name: 'candidateCompareFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: show('candidate', ['compare_candidates', 'bulk_compare_candidates']),
				options: [
					{
						displayName: 'Picked People',
						name: 'picks',
						type: 'fixedCollection',
						typeOptions: { multipleValues: true },
						placeholder: 'Add Pick',
						default: {},
						description:
							'When an answer comes back with status needs_disambiguation, add the candidate_id picked for each name that was asked and run again. Nothing is charged for the question.',
						options: [
							{
								name: 'pick',
								displayName: 'Pick',
								values: [
									{ displayName: 'Name', name: 'name', type: 'string', default: '', description: 'The name exactly as typed in the list' },
									{ displayName: 'Candidate ID', name: 'candidateId', type: 'string', default: '', description: 'The candidate_id of the person picked from that answer' },
								],
							},
						],
					},
				],
			},
			{
				displayName: 'Additional Fields',
				name: 'candidateFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: show('candidate', ['evaluate_candidate']),
				options: [
					{ displayName: 'Company', name: 'company', type: 'string', default: '', description: 'The company the candidate works at now' },
					{ displayName: 'LinkedIn URL', name: 'linkedinUrl', type: 'string', default: '', description: "The candidate's LinkedIn profile link" },
				],
			},

			// ════════════ Company ════════════
			...returnAllAndLimit('company', 'search', 'Each request returns up to 100.'),
			{
				displayName: 'Additional Filters',
				name: 'companyFilters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				displayOptions: show('company', ['search']),
				options: [
					{ displayName: 'Company Number', name: 'company_number', type: 'string', default: '', description: 'Exact company number' },
					{ displayName: 'Country', name: 'country', type: 'string', default: '', description: 'Registered address country' },
					{ displayName: 'Name Prefix', name: 'q', type: 'string', default: '', description: 'Company name prefix, matched from the start of the name' },
					{ displayName: 'Sector Code', name: 'sic', type: 'string', default: '', description: 'A standard industry classification code' },
					{ displayName: 'Status', name: 'status', type: 'string', default: '', description: 'Company status, for example active or dissolved' },
				],
			},
			{
				displayName: 'Company Number',
				name: 'companyNumber',
				type: 'string',
				default: '',
				required: true,
				description: 'The company number to fetch',
				displayOptions: show('company', ['get']),
			},

			// ════════════ Executive Change ════════════
			...returnAllAndLimit('executiveChange', 'get_executive_changes', 'You pay for each record returned.'),
			{
				displayName: 'Filters',
				name: 'execFilters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				description: 'Give at least one of Accession, CIK, Company, Person or a filing date',
				displayOptions: show('executiveChange', ['get_executive_changes']),
				options: [
					{ displayName: 'Accession', name: 'accession', type: 'string', default: '', description: 'Exact: one Form 8-K by its accession number. Use it alone.' },
					{ ...AFTER },
					{ displayName: 'CIK', name: 'cik', type: 'string', default: '', description: 'SEC CIK number: that company only' },
					{ displayName: 'Company', name: 'company', type: 'string', default: '', description: 'Words from the company name; every word must appear as a whole word' },
					{ ...CONSUMER },
					{ displayName: 'Filed From', name: 'filed_from', type: 'string', default: '', placeholder: 'YYYY-MM-DD', description: 'Filings filed on or after this date' },
					{ displayName: 'Filed To', name: 'filed_to', type: 'string', default: '', placeholder: 'YYYY-MM-DD', description: 'Filings filed on or before this date' },
					{
						displayName: 'Include Unconfirmed',
						name: 'include_unconfirmed',
						type: 'boolean',
						default: false,
						description: 'Whether to also return changes whose name or role the filing sentence alone does not confirm (marked confirmed_from_filing_text: false)',
					},
					{ displayName: 'Person', name: 'person', type: 'string', default: '', description: "The person's first and last name; every word must appear as a whole word" },
				],
			},

			// ════════════ Investor ════════════
			...returnAllAndLimit('investor', 'search', 'Each request returns up to 100.'),
			{
				displayName: 'Additional Filters',
				name: 'investorFilters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				displayOptions: show('investor', ['search']),
				options: [
					{ displayName: 'Country Code', name: 'country_code', type: 'string', default: '', description: 'Country code to filter by' },
					{ displayName: 'Query', name: 'q', type: 'string', default: '', description: 'Free-text search over name, thesis, and firm description' },
					{ displayName: 'Region', name: 'region', type: 'string', default: '', description: 'Region to filter by, for example NA, EU, APAC, ME' },
					{ displayName: 'Sector', name: 'sector', type: 'string', default: '', description: 'A recent investing sector to filter by' },
					{ displayName: 'Stage', name: 'stage', type: 'string', default: '', description: 'A recent investing stage, for example seed or series a' },
				],
			},
			{
				displayName: 'Investor ID',
				name: 'investorId',
				type: 'string',
				default: '',
				required: true,
				description: 'The investor identifier returned by Investor Search',
				displayOptions: show('investor', ['enrich']),
			},

			// ════════════ Job ════════════
			{
				displayName: 'Job ID',
				name: 'jobId',
				type: 'string',
				default: '',
				required: true,
				description: 'The job_id returned by a long check',
				displayOptions: show('job', ['get_job_result']),
			},

			// ════════════ Layoff ════════════
			{
				displayName: 'Employer',
				name: 'employer',
				type: 'string',
				default: '',
				required: true,
				description: 'Part of the employer name as the state lists it; at least 2 characters',
				displayOptions: show('layoff', ['find_warn_notices']),
			},
			...returnAllAndLimit('layoff', 'list_layoffs', 'You pay for rows returned, in blocks of 10.'),
			{
				displayName: 'Filters',
				name: 'layoffFilters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				displayOptions: show('layoff', ['list_layoffs']),
				options: [
					{ ...AFTER },
					{ displayName: 'Company', name: 'company', type: 'string', default: '', description: 'Part of the company name as filed; at least 2 characters' },
					{ ...CONSUMER },
					{ displayName: 'Date From', name: 'date_from', type: 'string', default: '', placeholder: 'YYYY-MM-DD', description: 'Notice or filing date on or after' },
					{ displayName: 'Date To', name: 'date_to', type: 'string', default: '', placeholder: 'YYYY-MM-DD', description: 'Notice or filing date on or before' },
					{ displayName: 'Min Employees', name: 'min_employees', type: 'number', typeOptions: { minValue: 1 }, default: 50, description: 'Only records stating at least this many employees' },
					{
						displayName: 'Source',
						name: 'source',
						type: 'options',
						options: [
							{ name: 'State Notices (WARN)', value: 'warn' },
							{ name: 'Company Filings (SEC 8-K)', value: 'sec_8k' },
						],
						default: 'warn',
						description: 'Only one kind of record. Leave out for both.',
					},
					{ displayName: 'State', name: 'state', type: 'string', default: '', description: 'Two-letter US state, for example CA. Returns state layoff notices only.' },
				],
			},

			// ════════════ Organization ════════════
			// Check as a Vendor
			{
				displayName: 'Identify By',
				name: 'vendorIdentifyBy',
				type: 'options',
				required: true,
				options: [
					{ name: 'CIK', value: 'cik' },
					{ name: 'Company Name', value: 'company' },
					{ name: 'Domain', value: 'domain' },
				],
				default: 'domain',
				description: 'How to find the company',
				displayOptions: show('organization', ['check_vendor_risk']),
			},
			{
				displayName: 'Domain',
				name: 'vendorDomain',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'twilio.com',
				description: "The company's website domain",
				displayOptions: { show: { resource: ['organization'], operation: ['check_vendor_risk'], vendorIdentifyBy: ['domain'] } },
			},
			{
				displayName: 'Company Name',
				name: 'vendorCompany',
				type: 'string',
				default: '',
				required: true,
				description: "The company's legal or trading name",
				displayOptions: { show: { resource: ['organization'], operation: ['check_vendor_risk'], vendorIdentifyBy: ['company'] } },
			},
			{
				displayName: 'CIK',
				name: 'vendorCik',
				type: 'string',
				default: '',
				required: true,
				description: 'SEC CIK number',
				displayOptions: { show: { resource: ['organization'], operation: ['check_vendor_risk'], vendorIdentifyBy: ['cik'] } },
			},
			{
				displayName: 'Additional Fields',
				name: 'vendorFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				description: 'Send the domain and the company name together for the most checks',
				displayOptions: show('organization', ['check_vendor_risk']),
				options: [
					{ displayName: 'CIK', name: 'cik', type: 'string', default: '', description: 'SEC CIK number' },
					{ displayName: 'Company Name', name: 'company', type: 'string', default: '', description: "The company's legal or trading name" },
					{ displayName: 'Domain', name: 'domain', type: 'string', default: '', description: "The company's website domain" },
				],
			},
			// Get Holders
			{
				displayName: 'Identify By',
				name: 'holdersIdentifyBy',
				type: 'options',
				required: true,
				options: [
					{ name: 'CIK', value: 'sec_cik' },
					{ name: 'Company Name', value: 'company' },
					{ name: 'Ticker', value: 'ticker' },
				],
				default: 'ticker',
				description: 'How to find the public company',
				displayOptions: show('organization', ['get_ownership']),
			},
			{
				displayName: 'Ticker',
				name: 'holdersTicker',
				type: 'string',
				default: '',
				required: true,
				description: "Exact: the ticker the SEC's list gives the company today",
				displayOptions: { show: { resource: ['organization'], operation: ['get_ownership'], holdersIdentifyBy: ['ticker'] } },
			},
			{
				displayName: 'CIK',
				name: 'holdersCik',
				type: 'string',
				default: '',
				required: true,
				description: "Exact: the company's SEC CIK number",
				displayOptions: { show: { resource: ['organization'], operation: ['get_ownership'], holdersIdentifyBy: ['sec_cik'] } },
			},
			{
				displayName: 'Company Name',
				name: 'holdersCompany',
				type: 'string',
				default: '',
				required: true,
				description: 'Words from the company name; every word must appear as a whole word. Several matches return the list, free.',
				displayOptions: { show: { resource: ['organization'], operation: ['get_ownership'], holdersIdentifyBy: ['company'] } },
			},
			// Check as a Nonprofit
			{
				displayName: 'Identify By',
				name: 'nonprofitIdentifyBy',
				type: 'options',
				required: true,
				options: [
					{ name: 'EIN', value: 'ein' },
					{ name: 'Name', value: 'name' },
				],
				default: 'ein',
				description: 'An EIN is exact; a name is not',
				displayOptions: show('organization', ['vet_nonprofit']),
			},
			{
				displayName: 'EIN',
				name: 'nonprofitEin',
				type: 'string',
				default: '',
				required: true,
				description: "The organization's employer identification number",
				displayOptions: { show: { resource: ['organization'], operation: ['vet_nonprofit'], nonprofitIdentifyBy: ['ein'] } },
			},
			{
				displayName: 'Name',
				name: 'nonprofitName',
				type: 'string',
				default: '',
				required: true,
				description: "The organization's legal name",
				displayOptions: { show: { resource: ['organization'], operation: ['vet_nonprofit'], nonprofitIdentifyBy: ['name'] } },
			},
			{
				displayName: 'Additional Fields',
				name: 'nonprofitFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: show('organization', ['vet_nonprofit']),
				options: [
					{
						displayName: 'Depth',
						name: 'mode',
						type: 'options',
						options: [
							{ name: 'Full', value: 'full' },
							{ name: 'Snapshot', value: 'snapshot' },
						],
						default: 'snapshot',
					},
					{ displayName: 'State', name: 'state', type: 'string', default: '', description: 'Two-letter state, narrows a name search' },
				],
			},
			// Check as a Federal Contractor
			{
				displayName: 'Company',
				name: 'contractorCompany',
				type: 'string',
				default: '',
				required: true,
				description: 'A name, a UEI or a CAGE code',
				displayOptions: show('organization', ['vet_federal_contractor']),
			},
			{
				displayName: 'Additional Fields',
				name: 'contractorFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: show('organization', ['vet_federal_contractor']),
				options: [
					{
						displayName: 'Depth',
						name: 'mode',
						type: 'options',
						options: [
							{ name: 'Full', value: 'full' },
							{ name: 'Snapshot', value: 'snapshot' },
						],
						default: 'snapshot',
					},
				],
			},

			// ════════════ Person ════════════
			{
				displayName: 'Name',
				name: 'personName',
				type: 'string',
				default: '',
				required: true,
				description: "The person's full name",
				displayOptions: show('person', ['enrich_person', 'vet_person', 'get_dossier']),
			},
			{
				displayName: 'Website',
				name: 'website',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'example.com',
				description: 'The company domain the email is at',
				displayOptions: show('person', ['find_email']),
			},
			{
				displayName: 'People',
				name: 'people',
				type: 'string',
				typeOptions: { rows: 4 },
				default: '',
				required: true,
				description: 'Names separated by commas or new lines',
				displayOptions: show('person', ['compare_people']),
			},
			{
				displayName: 'Additional Fields',
				name: 'enrichFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: show('person', ['enrich_person']),
				options: [
					{ displayName: 'Company', name: 'company', type: 'string', default: '' },
					{ displayName: 'Domain', name: 'domain', type: 'string', default: '', description: 'The company website domain' },
					{ displayName: 'LinkedIn URL', name: 'linkedin_url', type: 'string', default: '' },
					{ displayName: 'Mode', name: 'mode', type: 'string', default: '', description: 'Leave empty for the standard lookup' },
					{ displayName: 'Twitter Handle', name: 'twitter_handle', type: 'string', default: '' },
				],
			},
			{
				displayName: 'Additional Fields',
				name: 'claimsFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: show('person', ['vet_person']),
				options: [
					{ displayName: 'Claims', name: 'claims', type: 'string', typeOptions: { rows: 4 }, default: '', description: 'A bio or CV paragraph with the claims to check' },
					{ displayName: 'Company', name: 'company', type: 'string', default: '' },
					{ displayName: 'Title', name: 'title', type: 'string', default: '' },
				],
			},
			{
				displayName: 'Additional Fields',
				name: 'dossierFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: show('person', ['get_dossier']),
				options: [
					{ displayName: 'Company', name: 'company', type: 'string', default: '' },
					{ displayName: 'Title', name: 'title', type: 'string', default: '' },
				],
			},
			{
				displayName: 'Additional Fields',
				name: 'emailFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: show('person', ['find_email']),
				options: [{ displayName: 'Name', name: 'name', type: 'string', default: '', description: "The person's full name" }],
			},
			{
				displayName: 'Additional Fields',
				name: 'compareFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: show('person', ['compare_people']),
				options: [
					{ displayName: 'Context', name: 'context', type: 'string', default: '', description: 'What the ranking is for' },
					{
						displayName: 'Picked People',
						name: 'picks',
						type: 'fixedCollection',
						typeOptions: { multipleValues: true },
						placeholder: 'Add Pick',
						default: {},
						description:
							'When an answer comes back with status needs_disambiguation, add the candidate_id picked for each name that was asked and run again. Nothing is charged for the question.',
						options: [
							{
								name: 'pick',
								displayName: 'Pick',
								values: [
									{ displayName: 'Name', name: 'name', type: 'string', default: '', description: 'The name exactly as typed in the list' },
									{ displayName: 'Candidate ID', name: 'candidateId', type: 'string', default: '', description: 'The candidate_id of the person picked from that answer' },
								],
							},
						],
					},
				],
			},

			// ════════════ Private Raise ════════════
			{
				displayName: 'Company',
				name: 'raiseCompany',
				type: 'string',
				default: '',
				required: true,
				description: "The company's legal or trading name",
				displayOptions: show('raise', ['find_form_d_filings']),
			},
			...returnAllAndLimit('raise', 'list_form_d_raises', 'You pay for rows returned, in blocks of 10.'),
			{
				displayName: 'Filters',
				name: 'raiseFilters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				displayOptions: show('raise', ['list_form_d_raises']),
				options: [
					{ ...AFTER },
					{
						displayName: 'Amount Field',
						name: 'amount_field',
						type: 'options',
						options: [
							{ name: 'Sold So Far', value: 'sold' },
							{ name: 'Offering Size', value: 'offering' },
						],
						default: 'sold',
						description: 'Which filed figure Amount Min and Amount Max apply to',
					},
					{ displayName: 'Amount Max', name: 'amount_max', type: 'number', typeOptions: { minValue: 0 }, default: 0, description: 'Largest amount in US dollars' },
					{ displayName: 'Amount Min', name: 'amount_min', type: 'number', typeOptions: { minValue: 0 }, default: 0, description: 'Smallest amount in US dollars' },
					{ ...CONSUMER },
					{ displayName: 'Date From', name: 'date_from', type: 'string', default: '', placeholder: 'YYYY-MM-DD', description: 'Filed on or after. Default: 30 days before Date To.' },
					{ displayName: 'Date To', name: 'date_to', type: 'string', default: '', placeholder: 'YYYY-MM-DD', description: 'Filed on or before. Default: today. One search covers at most 93 days.' },
					{ displayName: 'First Time Only', name: 'first_time_only', type: 'boolean', default: false, description: 'Whether to return only filers with no earlier Form D in our records' },
					{ displayName: 'Include Amendments', name: 'include_amendments', type: 'boolean', default: false, description: 'Whether to also return amendments (Form D/A)' },
					{ displayName: 'Industry', name: 'industry', type: 'string', default: '', description: 'Form D industry group, exact words, for example Biotechnology or Other Technology' },
					{ displayName: 'State', name: 'state', type: 'string', default: '', description: "The filer's state, for example CA (SEC two-character code)" },
				],
			},

			// ════════════ Science & Registry ════════════
			{
				displayName: 'Query',
				name: 'query',
				type: 'string',
				default: '',
				required: true,
				description: 'Search terms',
				displayOptions: show('science', ['pubmed', 'fda']),
			},
			{
				displayName: 'Options',
				name: 'pubmedOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: show('science', ['pubmed']),
				options: [
					{ displayName: 'Date From', name: 'date_from', type: 'string', default: '', description: 'Earliest date, format YYYY/MM/DD' },
					{ displayName: 'Max Results', name: 'max_results', type: 'number', default: 10, description: 'Maximum number of results' },
					{ displayName: 'Sort', name: 'sort', type: 'string', default: 'relevance', description: 'Sort order, relevance or date' },
				],
			},
			{
				displayName: 'Options',
				name: 'biorxivOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: show('science', ['biorxiv']),
				options: [
					{ displayName: 'Days Back', name: 'days_back', type: 'number', default: 30, description: 'How many days back to look' },
					{ displayName: 'DOI', name: 'doi', type: 'string', default: '', description: 'Look up a specific preprint by its identifier' },
					{ displayName: 'Max Results', name: 'max_results', type: 'number', default: 15, description: 'Maximum number of results' },
					{ displayName: 'Query', name: 'query', type: 'string', default: '', description: 'Search terms' },
					{ displayName: 'Server', name: 'server', type: 'string', default: 'biorxiv', description: 'Preprint server, biorxiv or medrxiv' },
				],
			},
			{
				displayName: 'Options',
				name: 'clinicaltrialsOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: show('science', ['clinicaltrials']),
				options: [
					{ displayName: 'Condition', name: 'condition', type: 'string', default: '', description: 'Medical condition' },
					{ displayName: 'Intervention', name: 'intervention', type: 'string', default: '', description: 'Treatment or intervention' },
					{ displayName: 'Max Results', name: 'max_results', type: 'number', default: 10, description: 'Maximum number of results' },
					{ displayName: 'Phase', name: 'phase', type: 'string', default: '', description: 'Trial phase' },
					{ displayName: 'Query', name: 'query', type: 'string', default: '', description: 'Free-text search terms' },
					{ displayName: 'Sponsor', name: 'sponsor', type: 'string', default: '', description: 'Trial sponsor' },
					{ displayName: 'Status', name: 'status', type: 'string', default: 'RECRUITING', description: 'Trial status' },
				],
			},
			{
				displayName: 'Options',
				name: 'fdaOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: show('science', ['fda']),
				options: [
					{ displayName: 'Max Results', name: 'max_results', type: 'number', default: 10, description: 'Maximum number of results' },
					{ displayName: 'Type', name: 'type', type: 'string', default: 'approvals', description: 'Record type to search' },
				],
			},

			// ════════════ Web Page ════════════
			{
				displayName: 'URL',
				name: 'url',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'https://example.com/pricing',
				description: 'The web page to check',
				displayOptions: show('webPage', ['check_ai_access']),
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const out: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;
				const p = <T = string>(name: string, dflt?: unknown) => this.getNodeParameter(name, i, dflt) as T;
				const picksOf = () => ((((p<IDataObject>('compareFields', {}).picks || p<IDataObject>('candidateCompareFields', {}).picks) as IDataObject) || {}).pick as Array<{ name?: string; candidateId?: string }>) || [];
				const post = (path: string, body: IDataObject) => foxApisRequest.call(this, 'POST', path, clean(body));
				const returnAll = () => p<boolean>('returnAll', false);
				const limit = () => p<number>('limit', 50);
				let rows: IDataObject[] | undefined;
				let response: IDataObject = {};

				// ── paging: a cursor list (Form D, layoffs) ──
				const cursorList = async (path: string, filters: IDataObject): Promise<IDataObject[]> => {
					const all = returnAll();
					const max = all ? Infinity : limit();
					const got: IDataObject[] = [];
					let cursor: string | undefined;
					do {
						const want = Math.min(MAX_LIST_ROWS, max - got.length);
						const body: IDataObject = { ...clean(filters), limit: want };
						if (cursor) body.cursor = cursor;
						const page = await foxApisRequest.call(this, 'POST', path, body);
						const pageRows = Array.isArray(page.rows) ? (page.rows as IDataObject[]) : [];
						got.push(...pageRows);
						// an After poll is one request: it has its own next_cursor for the next run
						if (filters.after || !page.has_more || !page.next_cursor || pageRows.length === 0) break;
						cursor = String(page.next_cursor);
					} while (got.length < max);
					return got;
				};

				// ── paging: page-numbered routes ──
				const pagedList = async (
					fetch: (page: number, size: number) => Promise<{ rows: IDataObject[]; total?: number }>,
					most: number,
					maxPage = Infinity,
				): Promise<IDataObject[]> => {
					const all = returnAll();
					const max = all ? Infinity : limit();
					const size = all ? most : pageSizeFor(max, most);
					const got: IDataObject[] = [];
					for (let page = 1; page <= maxPage && got.length < max; page++) {
						const r = await fetch(page, size);
						got.push(...r.rows);
						if (r.rows.length < size || (r.total !== undefined && page * size >= r.total)) break;
					}
					return got.slice(0, max);
				};

				if (resource === 'investor') {
					if (operation === 'search') {
						const filters: IDataObject = { q: '', ...p<IDataObject>('investorFilters', {}) };   // 0.2.6: Query moved into Additional Filters
						delete filters.page;
						delete filters.page_size;
						rows = await pagedList(async (page, size) => {
							const r = await foxApisRequest.call(this, 'GET', `/v1/investors/search${buildQuery({ ...filters, page, page_size: size })}`);
							return { rows: Array.isArray(r) ? (r as IDataObject[]) : [] };
						}, MAX_SEARCH_PAGE_SIZE);
					} else if (operation === 'enrich') {
						response = await foxApisRequest.call(this, 'POST', `/v1/investors/${encodeURIComponent(p('investorId'))}/enrich`);
					}
				} else if (resource === 'company') {
					if (operation === 'search') {
						const filters: IDataObject = { q: '', ...p<IDataObject>('companyFilters', {}) };   // 0.2.6: Name Prefix moved into Additional Filters
						delete filters.page;
						delete filters.page_size;
						rows = await pagedList(async (page, size) => {
							const r = await foxApisRequest.call(this, 'GET', `/v1/companies/search${buildQuery({ ...filters, page, page_size: size })}`);
							return { rows: Array.isArray(r) ? (r as IDataObject[]) : [] };
						}, MAX_SEARCH_PAGE_SIZE);
					} else if (operation === 'get') {
						response = await foxApisRequest.call(this, 'GET', `/v1/companies/${encodeURIComponent(p('companyNumber'))}`);
					}
				} else if (resource === 'science') {
					if (operation === 'pubmed') {
						response = await post('/v1/science/pubmed/search', { query: p('query'), ...p<IDataObject>('pubmedOptions', {}) });
					} else if (operation === 'biorxiv') {
						response = await post('/v1/science/biorxiv/preprints', p<IDataObject>('biorxivOptions', {}));
					} else if (operation === 'clinicaltrials') {
						response = await post('/v1/science/clinicaltrials/search', p<IDataObject>('clinicaltrialsOptions', {}));
					} else if (operation === 'fda') {
						response = await post('/v1/science/fda/approvals', { query: p('query'), ...p<IDataObject>('fdaOptions', {}) });
					}
				} else if (resource === 'raise') {
					if (operation === 'list_form_d_raises') {
						const filters = { ...p<IDataObject>('raiseFilters', {}) };
						// an added amount left at 0 is no bound
						for (const k of ['amount_min', 'amount_max']) if (filters[k] === 0) delete filters[k];
						rows = await cursorList('/v1/raises/form-d/list', filters);
					} else if (operation === 'find_form_d_filings') {
						response = await post('/v1/brand/record', { name: p('raiseCompany') });
					}
				} else if (resource === 'layoff') {
					if (operation === 'list_layoffs') {
						rows = await cursorList('/v1/layoffs/list', p<IDataObject>('layoffFilters', {}));
					} else if (operation === 'find_warn_notices') {
						response = await post('/v1/layoffs/list', { company: p('employer'), source: 'warn' });
					}
				} else if (resource === 'executiveChange') {
					const filters = clean(p<IDataObject>('execFilters', {}));
					if (filters.after) {
						// a new-records poll is one request
						const r = await post('/v1/executive_changes', { ...filters, page_size: returnAll() ? MAX_EXEC_PAGE_SIZE : Math.min(limit(), MAX_EXEC_PAGE_SIZE) });
						rows = Array.isArray(r.records) ? (r.records as IDataObject[]) : [];
					} else {
						rows = await pagedList(
							async (page, size) => {
								const r = await post('/v1/executive_changes', { ...filters, page, page_size: size });
								return {
									rows: Array.isArray(r.records) ? (r.records as IDataObject[]) : [],
									total: typeof r.total_matching === 'number' ? r.total_matching : undefined,
								};
							},
							MAX_EXEC_PAGE_SIZE,
							MAX_EXEC_PAGE,
						);
					}
				} else if (resource === 'organization') {
					if (operation === 'check_vendor_risk') {
						const by = p('vendorIdentifyBy');
						const id = p(by === 'cik' ? 'vendorCik' : by === 'company' ? 'vendorCompany' : 'vendorDomain');
						response = await post('/v1/vendor_risk', { ...p<IDataObject>('vendorFields', {}), [by]: id });
					} else if (operation === 'get_ownership') {
						const by = p('holdersIdentifyBy');
						const id = p(by === 'sec_cik' ? 'holdersCik' : by === 'company' ? 'holdersCompany' : 'holdersTicker');
						response = await post('/v1/ownership', { [by]: id });
					} else if (operation === 'vet_nonprofit') {
						const by = p('nonprofitIdentifyBy');
						const id = p(by === 'name' ? 'nonprofitName' : 'nonprofitEin');
						response = await post('/v1/nonprofit_vet', { mode: 'snapshot', ...p<IDataObject>('nonprofitFields', {}), [by]: id });
					} else if (operation === 'vet_federal_contractor') {
						response = await post('/v1/govcon_vet', { mode: 'snapshot', ...p<IDataObject>('contractorFields', {}), company: p('contractorCompany') });
					}
				} else if (resource === 'person') {
					if (operation === 'enrich_person') {
						response = await post('/v1/enrich_person', { ...p<IDataObject>('enrichFields', {}), name: p('personName') });
					} else if (operation === 'vet_person') {
						response = await post('/v1/vet_person', { ...p<IDataObject>('claimsFields', {}), name: p('personName') });
					} else if (operation === 'get_dossier') {
						response = await post('/v1/get_dossier', { ...p<IDataObject>('dossierFields', {}), name: p('personName') });
					} else if (operation === 'find_email') {
						response = await post('/v1/find_email', { ...p<IDataObject>('emailFields', {}), website: p('website') });
					} else if (operation === 'compare_people') {
						const body = comparisonBody(this.getNode(), operation, 'subjects', clean({ subjects: p('people'), context: p<IDataObject>('compareFields', {}).context }), picksOf());
						response = await post('/v1/compare_people', body);
					}
				} else if (resource === 'candidate') {
					if (operation === 'evaluate_candidate') {
						response = await post('/v1/candidate_evaluate', {
							...p<IDataObject>('candidateFields', {}),
							candidateName: p('candidateName'),
							jobDescription: p('jobDescription'),
						});
					} else {
						const path = operation === 'bulk_compare_candidates' ? '/v1/bulk_candidate_compare' : '/v1/candidate_compare';
						const body = comparisonBody(this.getNode(), operation, 'candidates', clean({ candidates: p('candidates'), jobDescription: p('jobDescription') }), picksOf());
						response = await post(path, body);
					}
				} else if (resource === 'webPage') {
					response = await post('/v1/ai_access', { url: p('url') });
				} else if (resource === 'job') {
					const id = p('jobId').trim();
					if (!/^[A-Za-z0-9_-]{6,80}$/.test(id)) throw new NodeOperationError(this.getNode(), 'That is not a job ID.');
					response = await foxApisRequest.call(this, 'GET', `/v1/jobs/${id}`);
				}

				if (!rows) {
					if (Array.isArray(response)) rows = response as IDataObject[];
					else if (Array.isArray(response.rows)) rows = response.rows as IDataObject[];
					else rows = [response];
				}
				for (const row of rows) out.push({ json: row, pairedItem: { item: i } });
			} catch (error) {
				if (this.continueOnFail()) {
					out.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				// a NodeOperationError (a check before any call) or NodeApiError (a failed request) passes through as itself
				if (error instanceof NodeOperationError) throw new NodeOperationError(this.getNode(), error, { itemIndex: i });
				throw new NodeApiError(this.getNode(), error as unknown as JsonObject, { itemIndex: i });
			}
		}

		return [out];
	}
}
