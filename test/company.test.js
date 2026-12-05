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
		httpRequestWithAuthentication: async (_c, o) => { calls.push(o); return reply; },
		httpRequest: async (o) => { calls.push(o); return reply; },
	},
});

test('nineteen operations, sorted, no catch-all', () => {
	const ops = new FoxApisCompany().description.properties[0].options;
	assert.equal(ops.length, 19);
	assert.deepEqual(ops.map((o) => o.name), [...ops.map((o) => o.name)].sort((a, b) => a.localeCompare(b)));
	assert.ok(!ops.some((o) => /api_request/.test(o.value)));
});

test('a paid operation posts only filled fields and returns each row', async () => {
	const calls = [];
	const c = ctx({ operation: 'list_layoffs', list_layoffs__state: 'CA', list_layoffs__min_employees: '50', list_layoffs__company: '' }, { rows: [{ a: 1 }, { a: 2 }] }, calls);
	const out = await new FoxApisCompany().execute.call(c);
	assert.equal(calls[0].url, 'https://api.foxapis.com/v1/layoffs/list');
	assert.deepEqual(calls[0].body, { state: 'CA', min_employees: 50 });
	assert.equal(out[0].length, 2);
});

test('a free operation goes through the tool endpoint and parses its text', async () => {
	const calls = [];
	const c = ctx({ operation: 'find_warn_notices', find_warn_notices__company: 'Amazon' }, { result: { content: [{ text: '{"n":3}' }] } }, calls);
	const out = await new FoxApisCompany().execute.call(c);
	assert.equal(calls[0].url, 'https://foxapis.com/mcp');
	assert.equal(calls[0].body.params.name, 'free_warn_search');
	assert.deepEqual(out[0][0].json, { n: 3 });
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
	const ops = new FoxApisCompany().description.properties[0].options;
	for (const v of ['check_vendor_risk', 'vet_nonprofit', 'vet_federal_contractor', 'vet_person', 'evaluate_candidate', 'compare_candidates', 'bulk_compare_candidates', 'compare_people', 'get_dossier']) {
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
