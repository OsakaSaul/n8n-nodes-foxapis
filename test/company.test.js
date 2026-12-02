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

test('nine operations, sorted, no catch-all', () => {
	const ops = new FoxApisCompany().description.properties[0].options;
	assert.equal(ops.length, 9);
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
