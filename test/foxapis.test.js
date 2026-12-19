// node --test test/  (after npm run build). Runs the FoxApis node with a fake n8n context; the HTTP layer is mocked.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { FoxApis, pageSizeFor } = require('../dist/nodes/FoxApis/FoxApis.node.js');

/** reply: an object, or a function (options, callIndex) => object, for paging. */
const ctx = (params, reply, calls, cont = false) => ({
	getInputData: () => [{ json: {} }],
	getNodeParameter: (name, _i, dflt) => (name in params ? params[name] : dflt),
	getCredentials: async () => ({ apiKey: 'fxp_live_TEST', baseUrl: 'https://api.foxapis.com' }),
	getNode: () => ({ name: 'FoxAPIs', type: 'n8n-nodes-foxapis.foxApis', typeVersion: 1, parameters: {} }),
	continueOnFail: () => cont,
	helpers: {
		httpRequestWithAuthentication: async (_c, o) => {
			calls.push(o);
			return typeof reply === 'function' ? reply(o, calls.length - 1) : reply;
		},
		httpRequest: async () => {
			throw new Error('no unauthenticated request is allowed');
		},
	},
});
const run = (params, reply, calls = []) => new FoxApis().execute.call(ctx(params, reply, calls));
const props = () => new FoxApis().description.properties;
const sorted = (names) => [...names].sort((a, b) => a.localeCompare(b));
const DISCLAIMER = 'FoxAPIs proprietary research. Not intended to be the sole basis for hiring, credit or tenancy decisions.';

test('one node only, usable as a tool, on the main connection', () => {
	const pkg = require('../package.json');
	assert.deepEqual(pkg.n8n.nodes, ['dist/nodes/FoxApis/FoxApis.node.js']);
	assert.equal(fs.existsSync(require('path').join(__dirname, '../nodes/FoxApisCompany')), false);
	const d = new FoxApis().description;
	assert.equal(d.usableAsTool, true);
	assert.deepEqual(d.inputs, ['main']);
	assert.deepEqual(d.outputs, ['main']);
});

test('every resource of both former nodes is in one sorted Resource list, each with a sorted operation list', () => {
	const resources = props().find((p) => p.name === 'resource');
	const names = resources.options.map((o) => o.name);
	assert.deepEqual(names, sorted(names));
	for (const n of ['Candidate', 'Company', 'Executive Change', 'Investor', 'Job', 'Layoff', 'Organization', 'Person', 'Private Raise', 'Science & Registry', 'Web Page']) {
		assert.ok(names.includes(n), n);
	}
	assert.equal(resources.default, 'investor'); // saved 0.2.4 workflows do not store a default
	const lists = props().filter((p) => p.name === 'operation');
	assert.deepEqual(sorted(lists.map((l) => l.displayOptions.show.resource[0])), sorted(resources.options.map((o) => o.value)));
	for (const l of lists) {
		assert.ok(l.options.length <= 5);
		assert.deepEqual(l.options.map((o) => o.name), sorted(l.options.map((o) => o.name)));
		assert.ok(l.options.some((o) => o.value === l.default));
	}
	assert.equal(lists.flatMap((l) => l.options).length, 27); // 19 from Company Data + 8 from FoxAPIs
});

test('no Cursor, Page or Page Size field anywhere; paged operations have Return All and Limit', () => {
	const all = JSON.stringify(props());
	assert.ok(!/"(cursor|page|page_size)"/.test(all));
	assert.ok(!/"displayName":"(Cursor|Page|Page Size)"/.test(all));
	for (const [r, o] of [['raise', 'list_form_d_raises'], ['layoff', 'list_layoffs'], ['executiveChange', 'get_executive_changes'], ['investor', 'search'], ['company', 'search']]) {
		const ra = props().find((p) => p.name === 'returnAll' && p.displayOptions.show.resource[0] === r);
		const lim = props().find((p) => p.name === 'limit' && p.displayOptions.show.resource[0] === r);
		assert.ok(ra && ra.displayOptions.show.operation[0] === o, r);
		assert.deepEqual(lim.displayOptions.show.returnAll, [false], r);
	}
});

test('only required fields, Return All, Limit and Identify By sit at the top level', () => {
	const top = props().filter((p) => !['resource', 'operation', 'returnAll', 'limit'].includes(p.name) && p.type !== 'collection');
	for (const p of top) {
		const ok = p.required === true || /IdentifyBy$/.test(p.name) || p.name === 'q';
		assert.ok(ok, p.name);
	}
	const all = JSON.stringify(props());
	assert.ok(!/"displayName":"(Cik|Sec Cik|Linkedin Url)"/.test(all));
});

test('a Form D list with Return All follows next_cursor to the end', async () => {
	const calls = [];
	const pages = [
		{ rows: [{ id: 1 }, { id: 2 }], has_more: true, next_cursor: 'c1' },
		{ rows: [{ id: 3 }], has_more: false, next_cursor: null },
	];
	const out = await run({ resource: 'raise', operation: 'list_form_d_raises', returnAll: true, raiseFilters: { state: 'CA', amount_max: 0 } }, (_o, n) => pages[n], calls);
	assert.equal(calls.length, 2);
	assert.equal(calls[0].url, 'https://api.foxapis.com/v1/raises/form-d/list');
	assert.deepEqual(calls[0].body, { state: 'CA', limit: 500 });
	assert.deepEqual(calls[1].body, { state: 'CA', limit: 500, cursor: 'c1' });
	assert.equal(out[0].length, 3);
});

test('a layoff list with a Limit asks only for that many rows', async () => {
	const calls = [];
	const out = await run({ resource: 'layoff', operation: 'list_layoffs', returnAll: false, limit: 20, layoffFilters: { state: 'CA', min_employees: 50, company: '' } }, { rows: Array.from({ length: 20 }, (_, i) => ({ i })), has_more: true, next_cursor: 'x' }, calls);
	assert.equal(calls.length, 1);
	assert.deepEqual(calls[0].body, { state: 'CA', min_employees: 50, limit: 20 });
	assert.equal(out[0].length, 20);
});

test('an After poll is one request even with Return All', async () => {
	const calls = [];
	await run({ resource: 'raise', operation: 'list_form_d_raises', returnAll: true, raiseFilters: { after: 'auto', consumer: 'sales' } }, { rows: [{ a: 1 }], has_more: true, next_cursor: 'n' }, calls);
	assert.equal(calls.length, 1);
	assert.deepEqual(calls[0].body, { after: 'auto', consumer: 'sales', limit: 500 });
});

test('executive changes page by page number, exact page size for the limit', async () => {
	const calls = [];
	const reply = (o) => ({ records: Array.from({ length: o.body.page_size }, (_, i) => ({ p: o.body.page, i })), total_matching: 104 });
	const out = await run({ resource: 'executiveChange', operation: 'get_executive_changes', returnAll: false, limit: 30, execFilters: { company: 'Acme' } }, reply, calls);
	assert.deepEqual(calls.map((c) => [c.body.page, c.body.page_size]), [[1, 15], [2, 15]]);
	assert.equal(out[0].length, 30);
	const all = [];
	const out2 = await run({ resource: 'executiveChange', operation: 'get_executive_changes', returnAll: true, execFilters: { company: 'Acme' } }, reply, all);
	assert.equal(all.length, 5); // 104 matching at 25 a page
	assert.equal(out2[0].length, 125); // the mock fills every page; 5 pages cover 104
	assert.equal(pageSizeFor(37, 25), 1);
	assert.equal(pageSizeFor(10, 25), 10);
	assert.equal(pageSizeFor(200, 100), 100);
});

test('investor search: Return All stops at the first short page; page and page_size are no longer user fields', async () => {
	const calls = [];
	const reply = (_o, n) => (n < 2 ? Array.from({ length: 100 }, () => ({})) : [{}]);
	const out = await run({ resource: 'investor', operation: 'search', returnAll: true, investorFilters: { q: 'seed', page: 7, page_size: 3 } }, reply, calls);
	assert.equal(calls.length, 3);
	assert.equal(calls[0].url, 'https://api.foxapis.com/v1/investors/search?q=seed&page=1&page_size=100');
	assert.equal(out[0].length, 201);
});

test('Identify By sends the chosen identifier; the rest come from the collection', async () => {
	let calls = [];
	await run({ resource: 'organization', operation: 'check_vendor_risk', vendorIdentifyBy: 'domain', vendorDomain: 'twilio.com', vendorFields: { company: 'Twilio' } }, {}, calls);
	assert.equal(calls[0].url, 'https://api.foxapis.com/v1/vendor_risk');
	assert.deepEqual(calls[0].body, { company: 'Twilio', domain: 'twilio.com' });
	calls = [];
	await run({ resource: 'organization', operation: 'get_ownership', holdersIdentifyBy: 'sec_cik', holdersCik: '320193' }, {}, calls);
	assert.deepEqual(calls[0].body, { sec_cik: '320193' });
	calls = [];
	await run({ resource: 'organization', operation: 'vet_nonprofit', nonprofitIdentifyBy: 'name', nonprofitName: 'Red Cross', nonprofitFields: { state: 'DC' } }, {}, calls);
	assert.deepEqual(calls[0].body, { mode: 'snapshot', state: 'DC', name: 'Red Cross' });
});

test('person and candidate operations post the required field plus filled optional ones', async () => {
	let calls = [];
	await run({ resource: 'person', operation: 'enrich_person', personName: 'Ada Lovelace', enrichFields: { linkedin_url: 'https://linkedin.com/in/x', domain: '' } }, {}, calls);
	assert.deepEqual(calls[0].body, { linkedin_url: 'https://linkedin.com/in/x', name: 'Ada Lovelace' });
	calls = [];
	await run({ resource: 'person', operation: 'find_email', website: 'example.com' }, {}, calls);
	assert.deepEqual(calls[0].body, { website: 'example.com' });
	calls = [];
	await run({ resource: 'candidate', operation: 'evaluate_candidate', candidateName: 'B', jobDescription: 'CFO', candidateFields: { linkedinUrl: 'u' } }, {}, calls);
	assert.deepEqual(calls[0].body, { linkedinUrl: 'u', candidateName: 'B', jobDescription: 'CFO' });
});

test('name lists become the shapes the comparison routes take; one name is refused before any call', async () => {
	let calls = [];
	await run({ resource: 'person', operation: 'compare_people', people: 'A One, B Two\nC Three', compareFields: { context: 'speaker' } }, {}, calls);
	assert.deepEqual(calls[0].body, { subjects: [{ name: 'A One' }, { name: 'B Two' }, { name: 'C Three' }], context: 'speaker' });
	calls = [];
	const many = Array.from({ length: 21 }, (_, i) => `Person ${i}`).join(',');
	await run({ resource: 'candidate', operation: 'bulk_compare_candidates', candidates: many, jobDescription: 'CFO' }, {}, calls);
	assert.equal(calls[0].url, 'https://api.foxapis.com/v1/bulk_candidate_compare');
	assert.deepEqual(calls[0].body.sets.map((s) => s.subjects.length), [10, 9, 2]);
	calls = [];
	await assert.rejects(() => run({ resource: 'candidate', operation: 'compare_candidates', candidates: 'Only One', jobDescription: 'x' }, {}, calls), /Nothing was sent/);
	assert.equal(calls.length, 0);
});

test('a pick from a needs_disambiguation answer rides on its subject; the question itself comes back as data', async () => {
	let calls = [];
	const asked = { status: 'needs_disambiguation', credits_used: 0, subjects: [{ index: 0, typed: 'A One', status: 'ambiguous', candidates: [{ candidate_id: 'c1' }] }] };
	const out = await run({ resource: 'person', operation: 'compare_people', people: 'A One, B Two' }, asked, calls);
	assert.equal(out[0][0].json.status, 'needs_disambiguation');
	calls = [];
	await run({ resource: 'person', operation: 'compare_people', people: 'A One, B Two', compareFields: { picks: { pick: [{ name: 'a one', candidateId: 'c1' }] } } }, {}, calls);
	assert.deepEqual(calls[0].body.subjects, [{ name: 'A One', candidate_id: 'c1' }, { name: 'B Two' }]);
	calls = [];
	const many = Array.from({ length: 12 }, (_, i) => `Person ${i}`).join(',');
	await run({ resource: 'candidate', operation: 'bulk_compare_candidates', candidates: many, jobDescription: 'CFO', candidateCompareFields: { picks: { pick: [{ name: 'Person 11', candidateId: 'c11' }] } } }, {}, calls);
	assert.deepEqual(calls[0].body.sets[1].subjects.find((s) => s.name === 'Person 11'), { name: 'Person 11', candidate_id: 'c11' });
	calls = [];
	await assert.rejects(() => run({ resource: 'candidate', operation: 'compare_candidates', candidates: 'A, B', jobDescription: 'x', candidateCompareFields: { picks: { pick: [{ name: 'Zed', candidateId: 'z' }] } } }, {}, calls), /matches none/);
	assert.equal(calls.length, 0);
});

test('the WARN search and the Form D company record use the keyed REST routes', async () => {
	let calls = [];
	const out = await run({ resource: 'layoff', operation: 'find_warn_notices', employer: 'Amazon' }, { rows: [{ id: 1 }, { id: 2 }] }, calls);
	assert.deepEqual(calls[0].body, { company: 'Amazon', source: 'warn' });
	assert.equal(out[0].length, 2);
	calls = [];
	await run({ resource: 'raise', operation: 'find_form_d_filings', raiseCompany: 'Acme Robotics Inc' }, { company: {} }, calls);
	assert.equal(calls[0].url, 'https://api.foxapis.com/v1/brand/record');
	assert.deepEqual(calls[0].body, { name: 'Acme Robotics Inc' });
});

test('a job result is a free read of that job and nothing else', async () => {
	const calls = [];
	await run({ resource: 'job', operation: 'get_job_result', jobId: ' abc123-def456 ' }, { status: 'done' }, calls);
	assert.equal(calls[0].method, 'GET');
	assert.equal(calls[0].url, 'https://api.foxapis.com/v1/jobs/abc123-def456');
	await assert.rejects(() => run({ resource: 'job', operation: 'get_job_result', jobId: '../keys' }, {}, calls), /not a job ID/);
	assert.equal(calls.length, 1);
});

test('saved 0.2.4 Investor, Company and Science parameters still run', async () => {
	let calls = [];
	await run({ resource: 'company', operation: 'get', companyNumber: '00000006' }, { name: 'x' }, calls);
	assert.equal(calls[0].url, 'https://api.foxapis.com/v1/companies/00000006');
	calls = [];
	await run({ resource: 'science', operation: 'pubmed', query: 'crispr', pubmedOptions: { max_results: 5 } }, {}, calls);
	assert.deepEqual(calls[0].body, { query: 'crispr', max_results: 5 });
	const science = props().find((p) => p.name === 'operation' && p.displayOptions.show.resource[0] === 'science');
	assert.deepEqual(science.options.map((o) => o.value), ['biorxiv', 'clinicaltrials', 'fda', 'pubmed']);
});

test('a failed request reaches n8n as a NodeApiError; with Continue On Fail it becomes an item', async () => {
	const { NodeApiError } = require('n8n-workflow');
	const failing = (cont) => ({
		...ctx({ resource: 'webPage', operation: 'check_ai_access', url: 'https://example.com' }, {}, [], cont),
		helpers: {
			httpRequestWithAuthentication: async () => {
				const e = new Error('Request failed with status code 402');
				e.httpCode = '402';
				throw e;
			},
		},
	});
	await assert.rejects(() => new FoxApis().execute.call(failing(false)), (e) => e instanceof NodeApiError);
	const out = await new FoxApis().execute.call(failing(true));
	assert.ok(out[0][0].json.error);
});

test('every people and company check carries the disclaimer; no MCP call in the built code', () => {
	const ops = props().filter((p) => p.name === 'operation').flatMap((l) => l.options);
	for (const v of ['check_vendor_risk', 'vet_nonprofit', 'vet_federal_contractor', 'vet_person', 'evaluate_candidate', 'compare_candidates', 'bulk_compare_candidates', 'compare_people', 'get_dossier']) {
		assert.ok(ops.find((o) => o.value === v).description.endsWith(DISCLAIMER), v);
	}
	for (const f of ['../dist/nodes/FoxApis/FoxApis.node.js', '../dist/nodes/FoxApis/GenericFunctions.js']) {
		const code = fs.readFileSync(require.resolve(f), 'utf8');
		assert.ok(!/jsonrpc|tools\/call|\/mcp\b/i.test(code), f);
	}
});

test('0.2.6: no optional field sits at the top level: optional fields live in a collection (n8n review rule 3)', () => {
	const loose = props().filter(
		(x) => !['resource', 'operation', 'returnAll', 'limit'].includes(x.name) && !x.required && !['collection', 'fixedCollection', 'notice', 'options'].includes(x.type),
	);
	assert.deepEqual(loose.map((x) => x.name), []);
});
