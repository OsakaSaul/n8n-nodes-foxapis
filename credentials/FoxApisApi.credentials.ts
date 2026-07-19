import {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

/**
 * FoxAPIs API credential.
 *
 * FoxAPIs (https://api.foxapis.com) is a REST data API. Every request carries a
 * bearer key that begins with `fxp_live_`, minted at https://foxapis.com/trial.
 *
 * Auth model:
 *   `Authorization: Bearer fxp_live_...` on every request.
 *
 * Credential test:
 *   GET /v1/companies/search?page_size=1 — a free, authenticated read that runs
 *   the full key check without spending credits. A valid key returns HTTP 200;
 *   a missing or invalid key returns 401, surfaced as a credential-test failure.
 */
export class FoxApisApi implements ICredentialType {
	name = 'foxApisApi';
	displayName = 'FoxAPIs API';
	// eslint-disable-next-line n8n-nodes-base/cred-class-field-documentation-url-miscased
	documentationUrl = 'https://api.foxapis.com/docs';
	icon = 'file:foxapis.svg' as const;

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description:
				'Your FoxAPIs API key (begins with "fxp_live_"). Get one at https://foxapis.com/trial.',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://api.foxapis.com',
			required: true,
			description: 'FoxAPIs REST base URL. Override only for staging or self-hosted deployments.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl}}',
			url: '/v1/companies/search',
			qs: { page_size: 1 },
			method: 'GET',
			headers: {
				Accept: 'application/json',
			},
		},
	};
}
