import {
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	IDataObject,
} from 'n8n-workflow';

import { foxApisRequest } from './GenericFunctions';

/**
 * FoxAPIs — one REST node covering the FoxAPIs data surface.
 *
 * Resources and operations (every path confirmed against the live backend):
 *
 *   Investor
 *     Search        GET  /v1/investors/search
 *     Enrich        POST /v1/investors/{id}/enrich
 *   Company
 *     Search        GET  /v1/companies/search
 *     Get Profile   GET  /v1/companies/{company_number}
 *   Science & Registry (all POST with a small JSON body)
 *     PubMed          /v1/science/pubmed/search
 *     bioRxiv         /v1/science/biorxiv/preprints
 *     Clinical Trials /v1/science/clinicaltrials/search
 *     FDA             /v1/science/fda/approvals
 *     USPTO           /v1/patents/uspto/search
 *     Etherscan       /v1/crypto/etherscan/wallet
 *     DefiLlama       /v1/crypto/defillama/protocol
 *     BLS             /v1/labor/bls/salary
 *
 * All requests carry the `foxApisApi` bearer key. Search and profile reads are
 * free; enrich spends credits only when it delivers a contact.
 */

function buildQuery(params: IDataObject): string {
	const parts: string[] = [];
	for (const [k, v] of Object.entries(params)) {
		if (v === undefined || v === null || v === '') continue;
		parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
	}
	return parts.length ? `?${parts.join('&')}` : '';
}

export class FoxApis implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'FoxAPIs',
		name: 'foxApis',
		icon: 'file:icons/foxapis.svg',
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Query FoxAPIs — investors, UK companies, and public science and registry data',
		defaults: { name: 'FoxAPIs' },
		inputs: ['main'],
		outputs: ['main'],
		credentials: [{ name: 'foxApisApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Company', value: 'company' },
					{ name: 'Investor', value: 'investor' },
					{ name: 'Science & Registry', value: 'science' },
				],
				default: 'investor',
			},

			// ── Investor operations ──
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['investor'] } },
				options: [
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
				default: 'search',
			},

			// ── Company operations ──
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['company'] } },
				options: [
					{
						name: 'Get Profile',
						value: 'get',
						action: 'Get a company profile with control data',
						description: 'Get one company plus its persons of significant control',
					},
					{
						name: 'Search',
						value: 'search',
						action: 'Search the UK company register',
						description: 'Search UK companies by name prefix, number, status, country, or sector',
					},
				],
				default: 'search',
			},

			// ── Science & Registry operations ──
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['science'] } },
				options: [
					{
						name: 'bioRxiv Preprints',
						value: 'biorxiv',
						action: 'Search preprints',
						description: 'Search recent preprints',
					},
					{
						name: 'BLS Salary',
						value: 'bls',
						action: 'Look up salary data',
						description: 'Look up occupation salary data',
					},
					{
						name: 'Clinical Trials Search',
						value: 'clinicaltrials',
						action: 'Search clinical trials',
						description: 'Search clinical trials by condition, intervention, or sponsor',
					},
					{
						name: 'DefiLlama Protocol',
						value: 'defillama',
						action: 'Look up a protocol',
						description: 'Look up on-chain protocol metrics',
					},
					{
						name: 'Etherscan Wallet',
						value: 'etherscan',
						action: 'Look up a wallet',
						description: 'Look up a wallet balance and recent transactions',
					},
					{
						name: 'FDA Approvals',
						value: 'fda',
						action: 'Search regulatory records',
						description: 'Search drug and device regulatory records',
					},
					{
						name: 'PubMed Search',
						value: 'pubmed',
						action: 'Search biomedical papers',
						description: 'Search biomedical papers and abstracts',
					},
					{
						name: 'USPTO Patent Search',
						value: 'uspto',
						action: 'Search patents',
						description: 'Search patents by keyword, assignee, or inventor',
					},
				],
				default: 'pubmed',
			},

			// ── Investor: Search ──
			{
				displayName: 'Query',
				name: 'q',
				type: 'string',
				default: '',
				description: 'Free-text search over name, thesis, and firm description',
				displayOptions: { show: { resource: ['investor'], operation: ['search'] } },
			},
			{
				displayName: 'Additional Filters',
				name: 'investorFilters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				displayOptions: { show: { resource: ['investor'], operation: ['search'] } },
				options: [
					{ displayName: 'Country Code', name: 'country_code', type: 'string', default: '', description: 'Country code to filter by' },
					{ displayName: 'Page', name: 'page', type: 'number', default: 1, description: 'Page number, starting at 1' },
					{ displayName: 'Page Size', name: 'page_size', type: 'number', default: 25, description: 'Results per page (maximum 100)' },
					{ displayName: 'Region', name: 'region', type: 'string', default: '', description: 'Region to filter by, for example NA, EU, APAC, ME' },
					{ displayName: 'Sector', name: 'sector', type: 'string', default: '', description: 'A recent investing sector to filter by' },
					{ displayName: 'Stage', name: 'stage', type: 'string', default: '', description: 'A recent investing stage, for example seed or series a' },
				],
			},

			// ── Investor: Enrich ──
			{
				displayName: 'Investor ID',
				name: 'investorId',
				type: 'string',
				default: '',
				required: true,
				description: 'The investor identifier returned by Investor Search',
				displayOptions: { show: { resource: ['investor'], operation: ['enrich'] } },
			},

			// ── Company: Search ──
			{
				displayName: 'Name Prefix',
				name: 'q',
				type: 'string',
				default: '',
				description: 'Company name prefix, matched from the start of the name',
				displayOptions: { show: { resource: ['company'], operation: ['search'] } },
			},
			{
				displayName: 'Additional Filters',
				name: 'companyFilters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				displayOptions: { show: { resource: ['company'], operation: ['search'] } },
				options: [
					{ displayName: 'Company Number', name: 'company_number', type: 'string', default: '', description: 'Exact company number' },
					{ displayName: 'Country', name: 'country', type: 'string', default: '', description: 'Registered address country' },
					{ displayName: 'Page', name: 'page', type: 'number', default: 1, description: 'Page number, starting at 1' },
					{ displayName: 'Page Size', name: 'page_size', type: 'number', default: 25, description: 'Results per page (maximum 100)' },
					{ displayName: 'Sector Code', name: 'sic', type: 'string', default: '', description: 'A standard industry classification code' },
					{ displayName: 'Status', name: 'status', type: 'string', default: '', description: 'Company status, for example active or dissolved' },
				],
			},

			// ── Company: Get Profile ──
			{
				displayName: 'Company Number',
				name: 'companyNumber',
				type: 'string',
				default: '',
				required: true,
				description: 'The company number to fetch',
				displayOptions: { show: { resource: ['company'], operation: ['get'] } },
			},

			// ── Science: PubMed ──
			{
				displayName: 'Query',
				name: 'query',
				type: 'string',
				default: '',
				required: true,
				description: 'Search terms',
				displayOptions: { show: { resource: ['science'], operation: ['pubmed'] } },
			},
			{
				displayName: 'Options',
				name: 'pubmedOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { resource: ['science'], operation: ['pubmed'] } },
				options: [
					{ displayName: 'Date From', name: 'date_from', type: 'string', default: '', description: 'Earliest date, format YYYY/MM/DD' },
					{ displayName: 'Max Results', name: 'max_results', type: 'number', default: 10, description: 'Maximum number of results' },
					{ displayName: 'Sort', name: 'sort', type: 'string', default: 'relevance', description: 'Sort order, relevance or date' },
				],
			},

			// ── Science: bioRxiv ──
			{
				displayName: 'Options',
				name: 'biorxivOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { resource: ['science'], operation: ['biorxiv'] } },
				options: [
					{ displayName: 'Days Back', name: 'days_back', type: 'number', default: 30, description: 'How many days back to look' },
					{ displayName: 'DOI', name: 'doi', type: 'string', default: '', description: 'Look up a specific preprint by its identifier' },
					{ displayName: 'Max Results', name: 'max_results', type: 'number', default: 15, description: 'Maximum number of results' },
					{ displayName: 'Query', name: 'query', type: 'string', default: '', description: 'Search terms' },
					{ displayName: 'Server', name: 'server', type: 'string', default: 'biorxiv', description: 'Preprint server, biorxiv or medrxiv' },
				],
			},

			// ── Science: Clinical Trials ──
			{
				displayName: 'Options',
				name: 'clinicaltrialsOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { resource: ['science'], operation: ['clinicaltrials'] } },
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

			// ── Science: FDA ──
			{
				displayName: 'Query',
				name: 'query',
				type: 'string',
				default: '',
				required: true,
				description: 'Search terms',
				displayOptions: { show: { resource: ['science'], operation: ['fda'] } },
			},
			{
				displayName: 'Options',
				name: 'fdaOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { resource: ['science'], operation: ['fda'] } },
				options: [
					{ displayName: 'Max Results', name: 'max_results', type: 'number', default: 10, description: 'Maximum number of results' },
					{ displayName: 'Type', name: 'type', type: 'string', default: 'approvals', description: 'Record type to search' },
				],
			},

			// ── Science: USPTO ──
			{
				displayName: 'Options',
				name: 'usptoOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { resource: ['science'], operation: ['uspto'] } },
				options: [
					{ displayName: 'Assignee', name: 'assignee', type: 'string', default: '', description: 'Patent assignee' },
					{ displayName: 'Classification Code', name: 'cpc_code', type: 'string', default: '', description: 'Patent classification code' },
					{ displayName: 'Date From', name: 'date_from', type: 'string', default: '', description: 'Earliest date' },
					{ displayName: 'Date To', name: 'date_to', type: 'string', default: '', description: 'Latest date' },
					{ displayName: 'Inventor', name: 'inventor', type: 'string', default: '', description: 'Patent inventor' },
					{ displayName: 'Max Results', name: 'max_results', type: 'number', default: 10, description: 'Maximum number of results' },
					{ displayName: 'Query', name: 'query', type: 'string', default: '', description: 'Keyword search terms' },
				],
			},

			// ── Science: Etherscan ──
			{
				displayName: 'Wallet Address',
				name: 'address',
				type: 'string',
				default: '',
				required: true,
				description: 'The wallet address to look up',
				displayOptions: { show: { resource: ['science'], operation: ['etherscan'] } },
			},

			// ── Science: DefiLlama ──
			{
				displayName: 'Protocol',
				name: 'protocol',
				type: 'string',
				default: '',
				required: true,
				description: 'The protocol slug to look up',
				displayOptions: { show: { resource: ['science'], operation: ['defillama'] } },
			},

			// ── Science: BLS ──
			{
				displayName: 'Options',
				name: 'blsOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { resource: ['science'], operation: ['bls'] } },
				options: [
					{ displayName: 'Area', name: 'area', type: 'string', default: 'national', description: 'Geographic area' },
					{ displayName: 'Occupation', name: 'occupation', type: 'string', default: '', description: 'Occupation title' },
					{ displayName: 'Series ID', name: 'series_id', type: 'string', default: '', description: 'A specific data series identifier' },
				],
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
				let response: IDataObject | IDataObject[] = {};

				if (resource === 'investor') {
					if (operation === 'search') {
						const q = this.getNodeParameter('q', i, '') as string;
						const filters = this.getNodeParameter('investorFilters', i, {}) as IDataObject;
						const qs = buildQuery({ q, ...filters });
						response = (await foxApisRequest.call(this, 'GET', `/v1/investors/search${qs}`)) as unknown as IDataObject[];
					} else if (operation === 'enrich') {
						const id = this.getNodeParameter('investorId', i) as string;
						response = await foxApisRequest.call(this, 'POST', `/v1/investors/${encodeURIComponent(id)}/enrich`);
					}
				} else if (resource === 'company') {
					if (operation === 'search') {
						const q = this.getNodeParameter('q', i, '') as string;
						const filters = this.getNodeParameter('companyFilters', i, {}) as IDataObject;
						const qs = buildQuery({ q, ...filters });
						response = (await foxApisRequest.call(this, 'GET', `/v1/companies/search${qs}`)) as unknown as IDataObject[];
					} else if (operation === 'get') {
						const num = this.getNodeParameter('companyNumber', i) as string;
						response = await foxApisRequest.call(this, 'GET', `/v1/companies/${encodeURIComponent(num)}`);
					}
				} else if (resource === 'science') {
					if (operation === 'pubmed') {
						const query = this.getNodeParameter('query', i) as string;
						const opts = this.getNodeParameter('pubmedOptions', i, {}) as IDataObject;
						response = await foxApisRequest.call(this, 'POST', '/v1/science/pubmed/search', { query, ...opts });
					} else if (operation === 'biorxiv') {
						const opts = this.getNodeParameter('biorxivOptions', i, {}) as IDataObject;
						response = await foxApisRequest.call(this, 'POST', '/v1/science/biorxiv/preprints', { ...opts });
					} else if (operation === 'clinicaltrials') {
						const opts = this.getNodeParameter('clinicaltrialsOptions', i, {}) as IDataObject;
						response = await foxApisRequest.call(this, 'POST', '/v1/science/clinicaltrials/search', { ...opts });
					} else if (operation === 'fda') {
						const query = this.getNodeParameter('query', i) as string;
						const opts = this.getNodeParameter('fdaOptions', i, {}) as IDataObject;
						response = await foxApisRequest.call(this, 'POST', '/v1/science/fda/approvals', { query, ...opts });
					} else if (operation === 'uspto') {
						const opts = this.getNodeParameter('usptoOptions', i, {}) as IDataObject;
						response = await foxApisRequest.call(this, 'POST', '/v1/patents/uspto/search', { ...opts });
					} else if (operation === 'etherscan') {
						const address = this.getNodeParameter('address', i) as string;
						response = await foxApisRequest.call(this, 'POST', '/v1/crypto/etherscan/wallet', { address });
					} else if (operation === 'defillama') {
						const protocol = this.getNodeParameter('protocol', i) as string;
						response = await foxApisRequest.call(this, 'POST', '/v1/crypto/defillama/protocol', { protocol });
					} else if (operation === 'bls') {
						const opts = this.getNodeParameter('blsOptions', i, {}) as IDataObject;
						response = await foxApisRequest.call(this, 'POST', '/v1/labor/bls/salary', { ...opts });
					}
				}

				if (Array.isArray(response)) {
					for (const row of response) {
						out.push({ json: row as IDataObject, pairedItem: { item: i } });
					}
				} else {
					out.push({ json: response as IDataObject, pairedItem: { item: i } });
				}
			} catch (error) {
				if (this.continueOnFail()) {
					out.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				throw error;
			}
		}

		return [out];
	}
}
