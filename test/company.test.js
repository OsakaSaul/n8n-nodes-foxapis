// node --test test/  (after npm run build). Runs the FoxApisCompany node with a fake n8n context.
const test = require('node:test');
const assert = require('node:assert/strict');
const { FoxApisCompany } = require('../dist/nodes/FoxApisCompany/FoxApisCompany.node.js');

const ctx = (params, reply, calls) => ({
	getInputData: () => [{ json: {} }],
	getNodeParameter: (name, _i, dflt) => (name in params ? params[name] : dflt),
	getCredentials: async () => ({ apiKey: 'fxp_live_TEST', baseUrl: 'https://api.foxapis.com' }),
	getNode: () => ({ name: 'FoxAPIs Company Data' }),
	continueOnFail: () => false,
	helpers: {
		// the HTTP layer is mocked: every operation must go through the credential-authenticated REST request
		httpRequestWithAuthentication: async (_c, o) => { calls.push(o); return reply; },
		httpRequest: async () => { throw new Error('no unauthenticated request is allowed'); },
	},
});

const props = () => new FoxApisCompany().description.properties;
const sorted = (names) => [...names].sort((a, b) => a.localeCompare(b));
/** Version 1: the single operation list of 0.2.3 (saved workflows). */
const v1Ops = () => props().find((p) => p.name === 'operation' && p.displayOptions.show['@version'][0] === 1).options;
/** Version 1.1: one operation list per resource. */
const v11Lists = () => props().filter((p) => p.name === 'operation' && p.displayOptions.show['@version'][0] === 1.1);

test('version 1 keeps its nineteen operations, sorted, no catch-all', () => {
	const ops = v1Ops();
	assert.equal(ops.length, 19);
	assert.deepEqual(ops.map((o) => o.name), sorted(ops.map((o) => o.name)));
	assert.ok(!ops.some((o) => /api_request/.test(o.value)));
});

test('version 1.1 groups the same nineteen operations by resource, at most five each', () => {
	const d = new FoxApisCompany().description;
	assert.deepEqual(d.version, [1, 1.1]);
	assert.equal(d.defaultVersion, 1.1);
	const resources = props().find((p) => p.name === 'resource');
	assert.deepEqual(resources.displayOptions.show['@version'], [1.1]);
	const lists = v11Lists();
	assert.deepEqual(sorted(lists.map((l) => l.displayOptions.show.resource[0])), sorted(resources.options.map((r) => r.value)));
	for (const l of lists) {
		assert.ok(l.options.length <= 5, l.displayOptions.show.resource[0]);
		assert.deepEqual(l.options.map((o) => o.name), sorted(l.options.map((o) => o.name)));
		assert.ok(l.options.some((o) => o.value === l.default));
	}
	assert.deepEqual(sorted(lists.flatMap((l) => l.options.map((o) => o.value))), sorted(v1Ops().map((o) => o.value)));
});

test('both nodes can be used as tools and use the main connection', () => {
	const { FoxApis } = require('../dist/nodes/FoxApis/FoxApis.node.js');
	for (const d of [new FoxApisCompany().description, new FoxApis().description]) {
		assert.equal(d.usableAsTool, true);
		assert.deepEqual(d.inputs, ['main']);
		assert.deepEqual(d.outputs, ['main']);
	}
});

test('a paid operation posts only filled fields and returns each row', async () => {
	const calls = [];
	const c = ctx({ operation: 'list_layoffs', list_layoffs__state: 'CA', list_layoffs__min_employees: '50', list_layoffs__company: '' }, { rows: [{ a: 1 }, { a: 2 }] }, calls);
	const out = await new FoxApisCompany().execute.call(c);
	assert.equal(calls[0].url, 'https://api.foxapis.com/v1/layoffs/list');
	assert.deepEqual(calls[0].body, { state: 'CA', min_employees: 50 });
	assert.equal(out[0].length, 2);
});

test('the WARN search is the REST layoff list, state notices only', async () => {
	const calls = [];
	const out = await new FoxApisCompany().execute.call(ctx({ operation: 'find_warn_notices', find_warn_notices__company: 'Amazon' }, { rows: [{ id: 1 }, { id: 2 }, { id: 3 }] }, calls));
	assert.equal(calls.length, 1);
	assert.equal(calls[0].method, 'POST');
	assert.equal(calls[0].url, 'https://api.foxapis.com/v1/layoffs/list');
	assert.deepEqual(calls[0].body, { company: 'Amazon', source: 'warn' });
	assert.equal(out[0].length, 3);
});

test('the Form D search is the REST company record, asked by name', async () => {
	const calls = [];
	const out = await new FoxApisCompany().execute.call(ctx({ operation: 'find_form_d_filings', find_form_d_filings__company: 'Acme Robotics Inc' }, { company: { name: 'Acme Robotics Inc' }, form_d: [] }, calls));
	assert.equal(calls[0].method, 'POST');
	assert.equal(calls[0].url, 'https://api.foxapis.com/v1/brand/record');
	assert.deepEqual(calls[0].body, { name: 'Acme Robotics Inc' });
	assert.equal(out[0].length, 1);
});

test('no MCP call is left in the built code', () => {
	const fs = require('fs');
	for (const f of ['../dist/nodes/FoxApisCompany/FoxApisCompany.node.js', '../dist/nodes/FoxApis/FoxApis.node.js', '../dist/nodes/FoxApis/GenericFunctions.js']) {
		const code = fs.readFileSync(require.resolve(f), 'utf8');
		assert.ok(!/jsonrpc|tools\/call|\/mcp\b/i.test(code), f);
	}
});

test('a failed request reaches n8n as a NodeApiError; with Continue On Fail it becomes an item', async () => {
	const { NodeApiError } = require('n8n-workflow');
	const failing = (cont) => ({
		...ctx({ operation: 'check_ai_access', check_ai_access__url: 'https://example.com' }, {}, []),
		getNode: () => ({ name: 'FoxAPIs Company Data', type: 'n8n-nodes-foxapis.foxApisCompany', typeVersion: 1.1, parameters: {} }),
		continueOnFail: () => cont,
		helpers: { httpRequestWithAuthentication: async () => { const e = new Error('Request failed with status code 402'); e.httpCode = '402'; throw e; } },
	});
	await assert.rejects(() => new FoxApisCompany().execute.call(failing(false)), (e) => e instanceof NodeApiError);
	const out = await new FoxApisCompany().execute.call(failing(true));
	assert.ok(out[0][0].json.error);
});

const run = (params, reply, calls) => new FoxApisCompany().execute.call(ctx(params, reply, calls));

test('name lists become the shapes the comparison routes take', async () => {
	let calls = [];
	await run({ operation: 'compare_people', compare_people__subjects: 'A One, B Two\nC Three', compare_people__context: 'speaker' }, {}, calls);
	assert.deepEqual(calls[0].body, { subjects: [{ name: 'A One' }, { name: 'B Two' }, { name: 'C Three' }], context: 'speaker' });
	calls = [];
	const many = Array.from({ length: 21 }, (_, i) => `Person ${i}`).join(',');
	await run({ operation: 'bulk_compare_candidates', bulk_compare_candidates__candidates: many, bulk_compare_candidates__jobDescription: 'CFO' }, {}, calls);
	assert.deepEqual(calls[0].body.sets.map((s) => s.subjects.length), [10, 9, 2]);
	assert.ok(calls[0].body.sets.every((s) => s.jobDescription === 'CFO'));
});

test('one name is refused before any call', async () => {
	const calls = [];
	await assert.rejects(() => run({ operation: 'compare_candidates', compare_candidates__candidates: 'Only One' }, {}, calls), /Nothing was sent/);
	assert.equal(calls.length, 0);
});

test('a job result is a free read of that job and nothing else', async () => {
	const calls = [];
	await run({ operation: 'get_job_result', get_job_result__job_id: ' abc123-def456 ' }, { status: 'done' }, calls);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].method, 'GET');
	assert.equal(calls[0].url, 'https://api.foxapis.com/v1/jobs/abc123-def456');
	assert.equal(calls[0].body, undefined);
	await assert.rejects(() => run({ operation: 'get_job_result', get_job_result__job_id: '../keys' }, {}, calls), /not a job ID/);
	assert.equal(calls.length, 1);
});

test('after and consumer are sent with a new-records poll', async () => {
	const calls = [];
	await run({ operation: 'list_form_d_raises', list_form_d_raises__after: 'auto', list_form_d_raises__consumer: 'sales' }, { rows: [] }, calls);
	assert.deepEqual(calls[0].body, { after: 'auto', consumer: 'sales' });
});

test('every people and company check carries the disclaimer', () => {
	const line = 'FoxAPIs proprietary research. Not intended to be the sole basis for hiring, credit or tenancy decisions.';
	for (const ops of [v1Ops(), v11Lists().flatMap((l) => l.options)]) for (const v of ['check_vendor_risk', 'vet_nonprofit', 'vet_federal_contractor', 'vet_person', 'evaluate_candidate', 'compare_candidates', 'bulk_compare_candidates', 'compare_people', 'get_dossier']) {
		assert.ok(ops.find((o) => o.value === v).description.endsWith(line), v);
	}
});

test('the resource node offers only routes the live API still lists', () => {
	const { FoxApis } = require('../dist/nodes/FoxApis/FoxApis.node.js');
	const science = new FoxApis().description.properties.find((p) => p.name === 'operation' && p.displayOptions.show.resource[0] === 'science');
	assert.deepEqual(science.options.map((o) => o.value), ['biorxiv', 'clinicaltrials', 'fda', 'pubmed']);
	const code = require('fs').readFileSync(require.resolve('../dist/nodes/FoxApis/FoxApis.node.js'), 'utf8');
	assert.ok(!/uspto|etherscan|defillama|labor\/bls/i.test(code));
});
