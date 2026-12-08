import {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	INode,
	NodeApiError,
	NodeConnectionTypes,
	NodeOperationError,
} from 'n8n-workflow';
import type { JsonObject } from 'n8n-workflow';

import { foxApisRequest } from '../FoxApis/GenericFunctions';

// Fields follow the live FoxAPIs OpenAPI description (https://foxapis.com/openapi.json). Every operation calls the REST API at
// https://api.foxapis.com with the key from the FoxAPIs API credential.
const DISCLAIMER =
	'FoxAPIs proprietary research. Not intended to be the sole basis for hiring, credit or tenancy decisions.';

// path: the REST route. fields: the node fields sent in the body (or, for a GET, the job ID). rename: a field sent under another
// name. fixed: values always sent with the operation.
const ACTIONS: Record<
	string,
	{ path: string; method?: 'GET'; fields: string[]; rename?: Record<string, string>; fixed?: IDataObject }
> = {
	'enrich_person': { path: '/v1/enrich_person', fields: ['name', 'company', 'linkedin_url', 'twitter_handle', 'domain', 'mode'] },
	'find_email': { path: '/v1/find_email', fields: ['website', 'name'] },
	'list_form_d_raises': { path: '/v1/raises/form-d/list', fields: ['state', 'industry', 'amount_min', 'amount_max', 'amount_field', 'date_from', 'date_to', 'first_time_only', 'include_amendments', 'limit', 'cursor', 'after', 'consumer'] },
	'list_layoffs': { path: '/v1/layoffs/list', fields: ['state', 'company', 'date_from', 'date_to', 'min_employees', 'source', 'limit', 'cursor', 'after', 'consumer'] },
	'get_executive_changes': { path: '/v1/executive_changes', fields: ['accession', 'cik', 'company', 'person', 'filed_from', 'filed_to', 'include_unconfirmed', 'page', 'page_size', 'after', 'consumer'] },
	'check_vendor_risk': { path: '/v1/vendor_risk', fields: ['domain', 'company', 'cik'] },
	'get_ownership': { path: '/v1/ownership', fields: ['sec_cik', 'ticker', 'company'] },
	// a company's record by name holds the Form D raises we hold for it
	'find_form_d_filings': { path: '/v1/brand/record', fields: ['company'], rename: { company: 'name' } },
	// the layoff list, state notices only, under the employer name
	'find_warn_notices': { path: '/v1/layoffs/list', fields: ['company'], fixed: { source: 'warn' } },
	'check_ai_access': { path: '/v1/ai_access', fields: ['url'] },
	'vet_nonprofit': { path: '/v1/nonprofit_vet', fields: ['ein', 'name', 'state', 'mode'] },
	'vet_federal_contractor': { path: '/v1/govcon_vet', fields: ['company', 'mode'] },
	'vet_person': { path: '/v1/vet_person', fields: ['name', 'company', 'title', 'claims'] },
	'evaluate_candidate': { path: '/v1/candidate_evaluate', fields: ['candidateName', 'jobDescription', 'company', 'linkedinUrl'] },
	'compare_candidates': { path: '/v1/candidate_compare', fields: ['candidates', 'jobDescription'] },
	'bulk_compare_candidates': { path: '/v1/bulk_candidate_compare', fields: ['candidates', 'jobDescription'] },
	'compare_people': { path: '/v1/compare_people', fields: ['subjects', 'context'] },
	'get_dossier': { path: '/v1/get_dossier', fields: ['name', 'company', 'title'] },
	'get_job_result': { path: '/v1/jobs/', method: 'GET', fields: ['job_id'] },
};

/** Names separated by commas, semicolons or new lines. */
const splitNames = (value: string): string[] =>
	value
		.split(/[,;\n]+/)
		.map((n) => n.trim())
		.filter((n) => n !== '');

/** Turns the typed name lists into the shapes the comparison routes take. Throws before any call when too few or too many. */
function comparisonBody(node: INode, operation: string, body: IDataObject): IDataObject {
	const key = operation === 'compare_people' ? 'subjects' : 'candidates';
	const names = splitNames((body[key] as string) || '').map((name) => ({ name }));
	const most = operation === 'bulk_compare_candidates' ? 50 : 10;
	if (names.length < 2 || names.length > most) {
		throw new NodeOperationError(node, `Give 2 to ${most} names, separated by commas or new lines. Nothing was sent.`);
	}
	if (operation !== 'bulk_compare_candidates') return { ...body, [key]: names };
	const groups: Array<Array<{ name: string }>> = [];
	for (let i = 0; i < names.length; i += 10) groups.push(names.slice(i, i + 10));
	const last = groups[groups.length - 1];
	if (last.length === 1) last.unshift(groups[groups.length - 2].pop() as { name: string });
	const role = body.jobDescription ? { jobDescription: body.jobDescription } : {};
	return { sets: groups.map((subjects) => ({ subjects, ...role })) };
}

export class FoxApisCompany implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'FoxAPIs Company Data',
		name: 'foxApisCompany',
		icon: { light: 'file:icons/foxapis.svg', dark: 'file:icons/foxapis.svg' },
		group: ['transform'],
		// 1.1 (0.2.4): operations grouped by resource. Version 1 keeps its single operation list so saved workflows run unchanged;
		// both versions run the same operations through the same REST routes.
		version: [1, 1.1],
		defaultVersion: 1.1,
		subtitle: '={{$parameter["operation"]}}',
		description: 'New raises, layoffs and executive changes, plus company and people checks',
		defaults: { name: 'FoxAPIs Company Data' },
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
				displayOptions: { show: { '@version': [1.1] } },
				options: [
					{ name: 'Candidate', value: 'candidate' },
					{ name: 'Executive Change', value: 'executiveChange' },
					{ name: 'Job', value: 'job' },
					{ name: 'Layoff', value: 'layoff' },
					{ name: 'Organization', value: 'organization' },
					{ name: 'Person', value: 'person' },
					{ name: 'Private Raise', value: 'raise' },
					{ name: 'Web Page', value: 'webPage' },
				],
				default: 'raise',
			},

			// ── Version 1.1: operations by resource ──
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { '@version': [1.1], resource: ['candidate'] } },
				options: [
					{
						name: 'Compare',
						value: 'compare_candidates',
						description: 'Compare 2 to 10 candidates against a role, on sourced evidence. Charged per person summarised. Same credits as calling FoxAPIs directly; nothing found is not charged. ' + DISCLAIMER,
						action: 'Compare candidates',
					},
					{
						name: 'Compare in Bulk',
						value: 'bulk_compare_candidates',
						description: 'Compare 2 to 50 candidates against a role. Charged per person summarised. Same credits as calling FoxAPIs directly; nothing found is not charged. ' + DISCLAIMER,
						action: 'Compare candidates in bulk',
					},
					{
						name: 'Evaluate',
						value: 'evaluate_candidate',
						description: 'Evaluate one candidate against a role. Returns a job ID: read it with Job, Get Result. Same credits as calling FoxAPIs directly; nothing found is not charged. ' + DISCLAIMER,
						action: 'Evaluate a candidate',
					},
				],
				default: 'evaluate_candidate',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { '@version': [1.1], resource: ['executiveChange'] } },
				options: [
					{
						name: 'Search',
						value: 'get_executive_changes',
						description: 'Appointments and departures reported on SEC Form 8-K Item 5.02, one record per filing, newest first. Search by company, person, CIK or dates. 10 credits per record.',
						action: 'Search executive changes',
					},
				],
				default: 'get_executive_changes',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { '@version': [1.1], resource: ['job'] } },
				options: [
					{
						name: 'Get Result',
						value: 'get_job_result',
						description: 'Read the result of a long check by its job ID. Free.',
						action: 'Get a job result',
					},
				],
				default: 'get_job_result',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { '@version': [1.1], resource: ['layoff'] } },
				options: [
					{
						name: 'List',
						value: 'list_layoffs',
						description: 'A list of US layoff records, newest first: state layoff (WARN) notices and SEC 8-K Item 2.05 filings. Filter by state, company, dates and smallest headcount. Each row has its date and source link. 10 credits per 10 rows returned (a started 10 counts).',
						action: 'List layoff records',
					},
					{
						name: 'Search WARN Notices by Employer',
						value: 'find_warn_notices',
						description: 'State layoff (WARN) notices filed under an employer name, newest first, each with its date and source link. 10 credits per 10 rows returned (a started 10 counts); nothing when no row is returned.',
						action: 'Search WARN notices by employer',
					},
				],
				default: 'list_layoffs',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { '@version': [1.1], resource: ['organization'] } },
				options: [
					{
						name: 'Check as a Federal Contractor',
						value: 'vet_federal_contractor',
						description: 'Check one US federal contractor against the official records. A long check returns a job ID: read it with Job, Get Result, never run it again. Same credits as calling FoxAPIs directly; nothing found is not charged. ' + DISCLAIMER,
						action: 'Check a federal contractor',
					},
					{
						name: 'Check as a Nonprofit',
						value: 'vet_nonprofit',
						description: 'Check one US tax-exempt organization by EIN or name. Same credits as calling FoxAPIs directly; nothing found is not charged. ' + DISCLAIMER,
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
						description: 'Who holds a US public company, from its SEC filings. Give one of CIK, ticker or company name. 10 credits.',
						action: 'Get who holds a public company',
					},
				],
				default: 'check_vendor_risk',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { '@version': [1.1], resource: ['person'] } },
				options: [
					{
						name: 'Check Claims',
						value: 'vet_person',
						description: 'Check what a person says about themselves against public registers, one verdict per claim. Charged per claim checked. Same credits as calling FoxAPIs directly; nothing found is not charged. ' + DISCLAIMER,
						action: 'Check claims made by a person',
					},
					{
						name: 'Compare',
						value: 'compare_people',
						description: 'Rank 2 to 10 people side by side on sourced evidence. Charged per person summarised. Same credits as calling FoxAPIs directly; nothing found is not charged. ' + DISCLAIMER,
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
						description: 'Find the best email for a person at a company domain, with its check result: verified, risky or invalid. Charged only when an email is found. 10 credits.',
						action: 'Find a work email',
					},
					{
						name: 'Get Dossier',
						value: 'get_dossier',
						description: 'A sourced research report on one person. A new report returns a job ID: read it with Job, Get Result, never run it again. Same credits as calling FoxAPIs directly; nothing found is not charged. ' + DISCLAIMER,
						action: 'Get a dossier',
					},
				],
				default: 'find_email',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { '@version': [1.1], resource: ['raise'] } },
				options: [
					{
						name: 'Get Company Record',
						value: 'find_form_d_filings',
						description: 'One company record found by name, with the SEC Form D raises held for it, each with its source and date. Similar names can be different companies. 10 credits per record returned; nothing when there is no record.',
						action: 'Get a company record with its form d raises',
					},
					{
						name: 'List',
						value: 'list_form_d_raises',
						description: 'A list of SEC Form D filings (private raises), newest first. Filter by state, industry, amount, filing dates and first-time filers. Each row has the filed amounts and a source link. 10 credits per 10 rows returned (a started 10 counts).',
						action: 'List form d raises',
					},
				],
				default: 'list_form_d_raises',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { '@version': [1.1], resource: ['webPage'] } },
				options: [
					{
						name: 'Check AI Access',
						value: 'check_ai_access',
						description: 'Whether AI assistants may read a web page. Same credits as calling FoxAPIs directly; nothing found is not charged.',
						action: 'Check AI access',
					},
				],
				default: 'check_ai_access',
			},

			// ── Version 1: the single operation list of 0.2.3 and earlier (saved workflows) ──
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { '@version': [1] } },
				default: 'find_email',
				options: [
					{
						name: 'Check a Federal Contractor',
						value: 'vet_federal_contractor',
						description: 'Check one US federal contractor against the official records. A long check returns a job ID: read it with Get a Job Result, never run it again. Same credits as calling FoxAPIs directly; nothing found is not charged. ' + DISCLAIMER,
						action: 'Check a federal contractor',
					},
					{
						name: 'Check a Nonprofit',
						value: 'vet_nonprofit',
						description: 'Check one US tax-exempt organization by EIN or name. Same credits as calling FoxAPIs directly; nothing found is not charged. ' + DISCLAIMER,
						action: 'Check a nonprofit',
					},
					{
						name: "Check a Person's Claims",
						value: 'vet_person',
						description: 'Check what a person says about themselves against public registers, one verdict per claim. Charged per claim checked. Same credits as calling FoxAPIs directly; nothing found is not charged. ' + DISCLAIMER,
						action: 'Check claims made by a person',
					},
					{
						name: 'Check a Vendor',
						value: 'check_vendor_risk',
						description: 'Dated, sourced warning signs about the company behind a service: layoffs, time since the last Form D, executive departures, an acquisition, and silence on its public changelog. 10 credits. ' + DISCLAIMER,
						action: 'Check a vendor',
					},
					{
						name: 'Check AI Access',
						value: 'check_ai_access',
						description: 'Whether AI assistants may read a web page. Same credits as calling FoxAPIs directly; nothing found is not charged.',
						action: 'Check AI access',
					},
					{
						name: 'Compare Candidates',
						value: 'compare_candidates',
						description: 'Compare 2 to 10 candidates against a role, on sourced evidence. Charged per person summarised. Same credits as calling FoxAPIs directly; nothing found is not charged. ' + DISCLAIMER,
						action: 'Compare candidates',
					},
					{
						name: 'Compare Candidates in Bulk',
						value: 'bulk_compare_candidates',
						description: 'Compare 2 to 50 candidates against a role. Charged per person summarised. Same credits as calling FoxAPIs directly; nothing found is not charged. ' + DISCLAIMER,
						action: 'Compare candidates in bulk',
					},
					{
						name: 'Compare People',
						value: 'compare_people',
						description: 'Rank 2 to 10 people side by side on sourced evidence. Charged per person summarised. Same credits as calling FoxAPIs directly; nothing found is not charged. ' + DISCLAIMER,
						action: 'Compare people',
					},
					{
						name: 'Enrich a Person',
						value: 'enrich_person',
						description: 'Resolve a person to verified contact details and identity from a name and company or a profile link. 25 credits.',
						action: 'Enrich a person',
					},
					{
						name: 'Evaluate a Candidate',
						value: 'evaluate_candidate',
						description: 'Evaluate one candidate against a role. Returns a job ID: read it with Get a Job Result. Same credits as calling FoxAPIs directly; nothing found is not charged. ' + DISCLAIMER,
						action: 'Evaluate a candidate',
					},
					{
						name: 'Find a Work Email',
						value: 'find_email',
						description: 'Find the best email for a person at a company domain, with its check result: verified, risky or invalid. Charged only when an email is found. 10 credits.',
						action: 'Find a work email',
					},
					{
						name: 'Find Form D Raises by Company Name',
						value: 'find_form_d_filings',
						description: 'One company record found by name, with the SEC Form D raises held for it, each with its source and date. Similar names can be different companies. 10 credits per record returned; nothing when there is no record.',
						action: 'Find form d raises by company name',
					},
					{
						name: 'Find WARN Notices by Employer Name',
						value: 'find_warn_notices',
						description: 'State layoff (WARN) notices filed under an employer name, newest first, each with its date and source link. 10 credits per 10 rows returned (a started 10 counts); nothing when no row is returned.',
						action: 'Find WARN notices by employer name',
					},
					{
						name: 'Get a Dossier',
						value: 'get_dossier',
						description: 'A sourced research report on one person. A new report returns a job ID: read it with Get a Job Result, never run it again. Same credits as calling FoxAPIs directly; nothing found is not charged. ' + DISCLAIMER,
						action: 'Get a dossier',
					},
					{
						name: 'Get a Job Result',
						value: 'get_job_result',
						description: 'Read the result of a long check by its job ID. Free.',
						action: 'Get a job result',
					},
					{
						name: 'Get Executive Changes',
						value: 'get_executive_changes',
						description: 'Appointments and departures reported on SEC Form 8-K Item 5.02, one record per filing, newest first. Search by company, person, CIK or dates. 10 credits per record.',
						action: 'Get executive changes',
					},
					{
						name: 'List Form D Raises',
						value: 'list_form_d_raises',
						description: 'A list of SEC Form D filings (private raises), newest first. Filter by state, industry, amount, filing dates and first-time filers. Each row has the filed amounts and a source link. 10 credits per 10 rows returned (a started 10 counts).',
						action: 'List form d raises',
					},
					{
						name: 'List Layoff Records',
						value: 'list_layoffs',
						description: 'A list of US layoff records, newest first: state layoff (WARN) notices and SEC 8-K Item 2.05 filings. Filter by state, company, dates and smallest headcount. Each row has its date and source link. 10 credits per 10 rows returned (a started 10 counts).',
						action: 'List layoff records',
					},
					{
						name: 'Who Holds a Public Company',
						value: 'get_ownership',
						description: 'Who holds a US public company, from its SEC filings. Give one of CIK, ticker or company name. 10 credits.',
						action: 'Who holds a public company',
					},
				],
			},
			{
				displayName: 'Name',
				name: 'enrich_person__name',
				type: 'string',
				default: '',
				required: true,
				displayOptions: { show: { operation: ['enrich_person'] } },
			},
			{
				displayName: 'Company',
				name: 'enrich_person__company',
				type: 'string',
				default: '',
				displayOptions: { show: { operation: ['enrich_person'] } },
			},
			{
				displayName: 'Linkedin Url',
				name: 'enrich_person__linkedin_url',
				type: 'string',
				default: '',
				displayOptions: { show: { operation: ['enrich_person'] } },
			},
			{
				displayName: 'Twitter Handle',
				name: 'enrich_person__twitter_handle',
				type: 'string',
				default: '',
				displayOptions: { show: { operation: ['enrich_person'] } },
			},
			{
				displayName: 'Domain',
				name: 'enrich_person__domain',
				type: 'string',
				default: '',
				displayOptions: { show: { operation: ['enrich_person'] } },
			},
			{
				displayName: 'Mode',
				name: 'enrich_person__mode',
				type: 'string',
				default: '',
				displayOptions: { show: { operation: ['enrich_person'] } },
			},
			{
				displayName: 'Website',
				name: 'find_email__website',
				type: 'string',
				default: '',
				required: true,
				displayOptions: { show: { operation: ['find_email'] } },
			},
			{
				displayName: 'Name',
				name: 'find_email__name',
				type: 'string',
				default: '',
				displayOptions: { show: { operation: ['find_email'] } },
			},
			{
				displayName: 'State',
				name: 'list_form_d_raises__state',
				type: 'string',
				default: '',
				description: 'The filer\'s state, for example CA (SEC two-character code)',
				displayOptions: { show: { operation: ['list_form_d_raises'] } },
			},
			{
				displayName: 'Industry',
				name: 'list_form_d_raises__industry',
				type: 'string',
				default: '',
				description: 'Form D industry group, exact words, for example Biotechnology or Other Technology',
				displayOptions: { show: { operation: ['list_form_d_raises'] } },
			},
			{
				displayName: 'Amount Min',
				name: 'list_form_d_raises__amount_min',
				type: 'string',
				default: '',
				description: 'Smallest amount in US dollars',
				displayOptions: { show: { operation: ['list_form_d_raises'] } },
			},
			{
				displayName: 'Amount Max',
				name: 'list_form_d_raises__amount_max',
				type: 'string',
				default: '',
				description: 'Largest amount in US dollars',
				displayOptions: { show: { operation: ['list_form_d_raises'] } },
			},
			{
				displayName: 'Amount Field',
				name: 'list_form_d_raises__amount_field',
				type: 'string',
				default: '',
				description: 'Which filed figure amount_min and amount_max apply to: sold so far, or the offering size',
				displayOptions: { show: { operation: ['list_form_d_raises'] } },
			},
			{
				displayName: 'Date From',
				name: 'list_form_d_raises__date_from',
				type: 'string',
				default: '',
				description: 'Filed on or after (YYYY-MM-DD). Default: 30 days before date_to.',
				displayOptions: { show: { operation: ['list_form_d_raises'] } },
			},
			{
				displayName: 'Date To',
				name: 'list_form_d_raises__date_to',
				type: 'string',
				default: '',
				description: 'Filed on or before (YYYY-MM-DD). Default: today. One search covers at most 93 days',
				displayOptions: { show: { operation: ['list_form_d_raises'] } },
			},
			{
				displayName: 'First Time Only',
				name: 'list_form_d_raises__first_time_only',
				type: 'boolean',
				default: false,
				description: 'Whether only new filings from filers with no earlier Form D in our records',
				displayOptions: { show: { operation: ['list_form_d_raises'] } },
			},
			{
				displayName: 'Include Amendments',
				name: 'list_form_d_raises__include_amendments',
				type: 'boolean',
				default: false,
				description: 'Whether also return amendments (Form D/A)',
				displayOptions: { show: { operation: ['list_form_d_raises'] } },
			},
			{
				displayName: 'Limit',
				name: 'list_form_d_raises__limit',
				type: 'string',
				default: '',
				description: 'Most rows to return. You pay for rows returned, in blocks of 10.',
				displayOptions: { show: { operation: ['list_form_d_raises'] } },
			},
			{
				displayName: 'Cursor',
				name: 'list_form_d_raises__cursor',
				type: 'string',
				default: '',
				description: 'Next_cursor from the previous page, sent with the same filters',
				displayOptions: { show: { operation: ['list_form_d_raises'] } },
			},
			{
				displayName: 'State',
				name: 'list_layoffs__state',
				type: 'string',
				default: '',
				description: 'Two-letter US state, for example CA. Returns state layoff notices only.',
				displayOptions: { show: { operation: ['list_layoffs'] } },
			},
			{
				displayName: 'Company',
				name: 'list_layoffs__company',
				type: 'string',
				default: '',
				description: 'Part of the company name as filed; at least 2 characters',
				displayOptions: { show: { operation: ['list_layoffs'] } },
			},
			{
				displayName: 'Date From',
				name: 'list_layoffs__date_from',
				type: 'string',
				default: '',
				description: 'Notice or filing date on or after (YYYY-MM-DD)',
				displayOptions: { show: { operation: ['list_layoffs'] } },
			},
			{
				displayName: 'Date To',
				name: 'list_layoffs__date_to',
				type: 'string',
				default: '',
				description: 'Notice or filing date on or before (YYYY-MM-DD)',
				displayOptions: { show: { operation: ['list_layoffs'] } },
			},
			{
				displayName: 'Min Employees',
				name: 'list_layoffs__min_employees',
				type: 'string',
				default: '',
				description: 'Only records stating at least this many employees',
				displayOptions: { show: { operation: ['list_layoffs'] } },
			},
			{
				displayName: 'Source',
				name: 'list_layoffs__source',
				type: 'string',
				default: '',
				description: 'Warn for state notices only, sec_8k for company filings only. Leave out for both.',
				displayOptions: { show: { operation: ['list_layoffs'] } },
			},
			{
				displayName: 'Limit',
				name: 'list_layoffs__limit',
				type: 'string',
				default: '',
				description: 'Most rows to return. You pay for rows returned, in blocks of 10.',
				displayOptions: { show: { operation: ['list_layoffs'] } },
			},
			{
				displayName: 'Cursor',
				name: 'list_layoffs__cursor',
				type: 'string',
				default: '',
				description: 'Next_cursor from the previous page, sent with the same filters',
				displayOptions: { show: { operation: ['list_layoffs'] } },
			},
			{
				displayName: 'Accession',
				name: 'get_executive_changes__accession',
				type: 'string',
				default: '',
				description: 'Exact: one Form 8-K by its accession number. Send it alone.',
				displayOptions: { show: { operation: ['get_executive_changes'] } },
			},
			{
				displayName: 'Cik',
				name: 'get_executive_changes__cik',
				type: 'string',
				default: '',
				description: 'SEC CIK number: that company only',
				displayOptions: { show: { operation: ['get_executive_changes'] } },
			},
			{
				displayName: 'Company',
				name: 'get_executive_changes__company',
				type: 'string',
				default: '',
				description: 'Words from the company name; every word must appear as a whole word',
				displayOptions: { show: { operation: ['get_executive_changes'] } },
			},
			{
				displayName: 'Person',
				name: 'get_executive_changes__person',
				type: 'string',
				default: '',
				description: 'The person\'s first and last name; every word must appear as a whole word',
				displayOptions: { show: { operation: ['get_executive_changes'] } },
			},
			{
				displayName: 'Filed From',
				name: 'get_executive_changes__filed_from',
				type: 'string',
				default: '',
				description: 'Filings filed on or after this date (YYYY-MM-DD)',
				displayOptions: { show: { operation: ['get_executive_changes'] } },
			},
			{
				displayName: 'Filed To',
				name: 'get_executive_changes__filed_to',
				type: 'string',
				default: '',
				description: 'Filings filed on or before this date (YYYY-MM-DD)',
				displayOptions: { show: { operation: ['get_executive_changes'] } },
			},
			{
				displayName: 'Include Unconfirmed',
				name: 'get_executive_changes__include_unconfirmed',
				type: 'boolean',
				default: false,
				description: 'Whether also return changes whose name or role the filing sentence alone does not confirm. Each is marked confirmed_from_filing_text: false.',
				displayOptions: { show: { operation: ['get_executive_changes'] } },
			},
			{
				displayName: 'Page',
				name: 'get_executive_changes__page',
				type: 'string',
				default: '',
				displayOptions: { show: { operation: ['get_executive_changes'] } },
			},
			{
				displayName: 'Page Size',
				name: 'get_executive_changes__page_size',
				type: 'string',
				default: '',
				description: 'Most filings to return. You pay for each one returned.',
				displayOptions: { show: { operation: ['get_executive_changes'] } },
			},
			{
				displayName: 'Domain',
				name: 'check_vendor_risk__domain',
				type: 'string',
				default: '',
				description: 'The company\'s website domain, for example twilio.com',
				displayOptions: { show: { operation: ['check_vendor_risk'] } },
			},
			{
				displayName: 'Company',
				name: 'check_vendor_risk__company',
				type: 'string',
				default: '',
				description: 'The company\'s legal or trading name, for example Twilio. Send it with the domain for the most checks.',
				displayOptions: { show: { operation: ['check_vendor_risk'] } },
			},
			{
				displayName: 'Cik',
				name: 'check_vendor_risk__cik',
				type: 'string',
				default: '',
				description: 'SEC CIK number',
				displayOptions: { show: { operation: ['check_vendor_risk'] } },
			},
			{
				displayName: 'Sec Cik',
				name: 'get_ownership__sec_cik',
				type: 'string',
				default: '',
				description: 'Exact: the company\'s SEC CIK number',
				displayOptions: { show: { operation: ['get_ownership'] } },
			},
			{
				displayName: 'Ticker',
				name: 'get_ownership__ticker',
				type: 'string',
				default: '',
				description: 'Exact: the ticker the SEC\'s list gives the company today',
				displayOptions: { show: { operation: ['get_ownership'] } },
			},
			{
				displayName: 'Company',
				name: 'get_ownership__company',
				type: 'string',
				default: '',
				description: 'Words from the company name; every word must appear as a whole word. Several matches return the list, free.',
				displayOptions: { show: { operation: ['get_ownership'] } },
			},
			{
				displayName: 'Company',
				name: 'find_form_d_filings__company',
				type: 'string',
				default: '',
				required: true,
				description: 'The company\'s legal or trading name',
				displayOptions: { show: { operation: ['find_form_d_filings'] } },
			},
			{
				displayName: 'Company',
				name: 'find_warn_notices__company',
				type: 'string',
				default: '',
				required: true,
				description: 'Part of the employer name as the state lists it; at least 2 characters',
				displayOptions: { show: { operation: ['find_warn_notices'] } },
			},
			{
				displayName: 'After',
				name: 'list_form_d_raises__after',
				type: 'string',
				default: '',
				description: 'Only records new since your last run. Send auto and we keep your place: the first run returns up to 3 recent rows free. Leave empty to search.',
				displayOptions: { show: { operation: ['list_form_d_raises'] } },
			},
			{
				displayName: 'Consumer',
				name: 'list_form_d_raises__consumer',
				type: 'string',
				default: '',
				description: 'Only with After = auto: a name for this workflow, so two workflows keep separate places',
				displayOptions: { show: { operation: ['list_form_d_raises'] } },
			},
			{
				displayName: 'After',
				name: 'list_layoffs__after',
				type: 'string',
				default: '',
				description: 'Only records new since your last run. Send auto and we keep your place: the first run returns up to 3 recent rows free. Leave empty to search.',
				displayOptions: { show: { operation: ['list_layoffs'] } },
			},
			{
				displayName: 'Consumer',
				name: 'list_layoffs__consumer',
				type: 'string',
				default: '',
				description: 'Only with After = auto: a name for this workflow, so two workflows keep separate places',
				displayOptions: { show: { operation: ['list_layoffs'] } },
			},
			{
				displayName: 'After',
				name: 'get_executive_changes__after',
				type: 'string',
				default: '',
				description: 'Only records new since your last run. Send auto and we keep your place: the first run returns up to 3 recent rows free. Leave empty to search.',
				displayOptions: { show: { operation: ['get_executive_changes'] } },
			},
			{
				displayName: 'Consumer',
				name: 'get_executive_changes__consumer',
				type: 'string',
				default: '',
				description: 'Only with After = auto: a name for this workflow, so two workflows keep separate places',
				displayOptions: { show: { operation: ['get_executive_changes'] } },
			},
			{
				displayName: 'URL',
				name: 'check_ai_access__url',
				type: 'string',
				default: '',
				required: true,
				description: 'The web page to check, for example https://example.com/pricing',
				displayOptions: { show: { operation: ['check_ai_access'] } },
			},
			{
				displayName: 'EIN',
				name: 'vet_nonprofit__ein',
				type: 'string',
				default: '',
				description: 'Give the EIN or the name. An EIN is exact; a name is not.',
				displayOptions: { show: { operation: ['vet_nonprofit'] } },
			},
			{
				displayName: 'Name',
				name: 'vet_nonprofit__name',
				type: 'string',
				default: '',
				description: 'The organization\'s legal name',
				displayOptions: { show: { operation: ['vet_nonprofit'] } },
			},
			{
				displayName: 'State',
				name: 'vet_nonprofit__state',
				type: 'string',
				default: '',
				description: 'Two-letter state, narrows a name search',
				displayOptions: { show: { operation: ['vet_nonprofit'] } },
			},
			{
				displayName: 'Depth',
				name: 'vet_nonprofit__mode',
				type: 'options',
				options: [
					{ name: 'Full', value: 'full' },
					{ name: 'Snapshot', value: 'snapshot' },
				],
				default: 'snapshot',
				displayOptions: { show: { operation: ['vet_nonprofit'] } },
			},
			{
				displayName: 'Company',
				name: 'vet_federal_contractor__company',
				type: 'string',
				default: '',
				required: true,
				description: 'A name, a UEI or a CAGE code',
				displayOptions: { show: { operation: ['vet_federal_contractor'] } },
			},
			{
				displayName: 'Depth',
				name: 'vet_federal_contractor__mode',
				type: 'options',
				options: [
					{ name: 'Full', value: 'full' },
					{ name: 'Snapshot', value: 'snapshot' },
				],
				default: 'snapshot',
				displayOptions: { show: { operation: ['vet_federal_contractor'] } },
			},
			{
				displayName: 'Name',
				name: 'vet_person__name',
				type: 'string',
				default: '',
				required: true,
				displayOptions: { show: { operation: ['vet_person'] } },
			},
			{
				displayName: 'Company',
				name: 'vet_person__company',
				type: 'string',
				default: '',
				displayOptions: { show: { operation: ['vet_person'] } },
			},
			{
				displayName: 'Title',
				name: 'vet_person__title',
				type: 'string',
				default: '',
				displayOptions: { show: { operation: ['vet_person'] } },
			},
			{
				displayName: 'Claims',
				name: 'vet_person__claims',
				type: 'string',
				typeOptions: { rows: 4 },
				default: '',
				description: 'A bio or CV paragraph with the claims to check',
				displayOptions: { show: { operation: ['vet_person'] } },
			},
			{
				displayName: 'Candidate Name',
				name: 'evaluate_candidate__candidateName',
				type: 'string',
				default: '',
				required: true,
				displayOptions: { show: { operation: ['evaluate_candidate'] } },
			},
			{
				displayName: 'Job Description',
				name: 'evaluate_candidate__jobDescription',
				type: 'string',
				typeOptions: { rows: 4 },
				default: '',
				required: true,
				displayOptions: { show: { operation: ['evaluate_candidate'] } },
			},
			{
				displayName: 'Company',
				name: 'evaluate_candidate__company',
				type: 'string',
				default: '',
				displayOptions: { show: { operation: ['evaluate_candidate'] } },
			},
			{
				displayName: 'LinkedIn URL',
				name: 'evaluate_candidate__linkedinUrl',
				type: 'string',
				default: '',
				displayOptions: { show: { operation: ['evaluate_candidate'] } },
			},
			{
				displayName: 'Candidates',
				name: 'compare_candidates__candidates',
				type: 'string',
				typeOptions: { rows: 4 },
				default: '',
				required: true,
				description: 'Names separated by commas or new lines',
				displayOptions: { show: { operation: ['compare_candidates'] } },
			},
			{
				displayName: 'Job Description',
				name: 'compare_candidates__jobDescription',
				type: 'string',
				typeOptions: { rows: 4 },
				default: '',
				required: true,
				displayOptions: { show: { operation: ['compare_candidates'] } },
			},
			{
				displayName: 'Candidates',
				name: 'bulk_compare_candidates__candidates',
				type: 'string',
				typeOptions: { rows: 4 },
				default: '',
				required: true,
				description: 'Names separated by commas or new lines',
				displayOptions: { show: { operation: ['bulk_compare_candidates'] } },
			},
			{
				displayName: 'Job Description',
				name: 'bulk_compare_candidates__jobDescription',
				type: 'string',
				typeOptions: { rows: 4 },
				default: '',
				required: true,
				displayOptions: { show: { operation: ['bulk_compare_candidates'] } },
			},
			{
				displayName: 'People',
				name: 'compare_people__subjects',
				type: 'string',
				typeOptions: { rows: 4 },
				default: '',
				required: true,
				description: 'Names separated by commas or new lines',
				displayOptions: { show: { operation: ['compare_people'] } },
			},
			{
				displayName: 'Context',
				name: 'compare_people__context',
				type: 'string',
				default: '',
				description: 'What the ranking is for',
				displayOptions: { show: { operation: ['compare_people'] } },
			},
			{
				displayName: 'Name',
				name: 'get_dossier__name',
				type: 'string',
				default: '',
				required: true,
				displayOptions: { show: { operation: ['get_dossier'] } },
			},
			{
				displayName: 'Company',
				name: 'get_dossier__company',
				type: 'string',
				default: '',
				displayOptions: { show: { operation: ['get_dossier'] } },
			},
			{
				displayName: 'Title',
				name: 'get_dossier__title',
				type: 'string',
				default: '',
				displayOptions: { show: { operation: ['get_dossier'] } },
			},
			{
				displayName: 'Job ID',
				name: 'get_job_result__job_id',
				type: 'string',
				default: '',
				required: true,
				description: 'The job_id returned by a long check',
				displayOptions: { show: { operation: ['get_job_result'] } },
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const out: INodeExecutionData[] = [];
		for (let i = 0; i < items.length; i++) {
			try {
				const operation = this.getNodeParameter('operation', i) as string;
				const action = ACTIONS[operation];
				const body: IDataObject = {};
				for (const f of action.fields) {
					const v = this.getNodeParameter(`${operation}__${f}`, i, '') as string | boolean;
					if (v === '' || v === false || v === undefined) continue;
					body[action.rename?.[f] ?? f] = typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) && /(limit|amount|employees|min_|max_)/.test(f) ? Number(v) : v;
				}
				Object.assign(body, action.fixed);
				let response: IDataObject;
				if (action.method === 'GET') {
					const id = String(body.job_id || '').trim();
					if (!/^[A-Za-z0-9_-]{6,80}$/.test(id)) throw new NodeOperationError(this.getNode(), 'That is not a job ID.');
					response = await foxApisRequest.call(this, 'GET', `${action.path}${id}`);
				} else {
					const names = /^(compare_|bulk_compare_)/.test(operation);
					response = await foxApisRequest.call(this, 'POST', action.path, names ? comparisonBody(this.getNode(), operation, body) : body);
				}
				const rows = Array.isArray(response.rows) ? (response.rows as IDataObject[]) : [response];
				for (const r of rows) out.push({ json: r, pairedItem: { item: i } });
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
