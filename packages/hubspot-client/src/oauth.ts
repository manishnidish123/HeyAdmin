/**
 * HubSpot OAuth client for the public app. Endpoints (verified against HubSpot's developer docs):
 *   authorize  GET  {app}/oauth/authorize                 (scope / optional_scope space separated)
 *   token      POST {api}/oauth/2026-09/token             (form body; access token lives 30 min)
 *   uninstall  DELETE {api}/appinstalls/2026-09/external-install  (Bearer access token)
 * Secrets and tokens are never logged here and never included in error messages.
 */
export const OAUTH_VERSION = '2026-09';

/** Must match `requiredScopes` in hubspot/project/src/app/app-hsmeta.json. */
export const HUBSPOT_SCOPES = [
  'oauth',
  'crm.objects.contacts.read',
  'crm.objects.contacts.write',
  // Needed to create the `hey_agent_*` contact properties (the unique lead ID used for idempotent upserts).
  'crm.schemas.contacts.read',
  'crm.schemas.contacts.write',
] as const;
/** `oauth` is implied by any OAuth grant; the CRM scopes are what the app actually needs. */
export const REQUIRED_CRM_SCOPES = [
  'crm.objects.contacts.read',
  'crm.objects.contacts.write',
  'crm.schemas.contacts.read',
  'crm.schemas.contacts.write',
];

export interface TokenSet {
  accessToken: string;
  refreshToken: string;
  /** Seconds until the access token expires (1800 per the docs). */
  expiresIn: number;
  hubId: number;
  scopes: string[];
}

/** HubSpot rejected or failed a request. `code` is OAuth's `error` (e.g. invalid_grant). */
export class HubSpotApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'HubSpotApiError';
  }
  /** The refresh token or auth code is dead; retrying cannot help. */
  get isGrantRevoked(): boolean {
    return this.code === 'invalid_grant' || this.code === 'BAD_REFRESH_TOKEN';
  }
}

export interface HubSpotOAuthConfig {
  clientId: string;
  clientSecret: string;
  apiBaseUrl: string;
  appBaseUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class HubSpotOAuthClient {
  private readonly doFetch: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly cfg: HubSpotOAuthConfig) {
    this.doFetch = cfg.fetchImpl ?? fetch;
    this.timeoutMs = cfg.timeoutMs ?? 10_000;
  }

  authorizeUrl(params: { redirectUri: string; state: string }): string {
    const url = new URL('/oauth/authorize', this.cfg.appBaseUrl);
    url.searchParams.set('client_id', this.cfg.clientId);
    url.searchParams.set('redirect_uri', params.redirectUri);
    url.searchParams.set('scope', HUBSPOT_SCOPES.join(' '));
    url.searchParams.set('state', params.state);
    return url.toString();
  }

  exchangeCode(code: string, redirectUri: string): Promise<TokenSet> {
    return this.tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
    });
  }

  refresh(refreshToken: string): Promise<TokenSet> {
    return this.tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  /** Tells HubSpot this account is disconnecting (required by Marketplace certification). */
  async uninstall(accessToken: string): Promise<void> {
    const res = await this.send(`/appinstalls/${OAUTH_VERSION}/external-install`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) throw await this.toError(res);
  }

  private async tokenRequest(fields: Record<string, string>): Promise<TokenSet> {
    const body = new URLSearchParams({
      ...fields,
      client_id: this.cfg.clientId,
      client_secret: this.cfg.clientSecret,
    });
    const res = await this.send(`/oauth/${OAUTH_VERSION}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body,
    });
    if (!res.ok) throw await this.toError(res);
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (
      !json ||
      typeof json.access_token !== 'string' ||
      typeof json.refresh_token !== 'string' ||
      typeof json.expires_in !== 'number' ||
      typeof json.hub_id !== 'number'
    )
      throw new HubSpotApiError(502, 'bad_response', 'Unexpected response from HubSpot');
    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token,
      expiresIn: json.expires_in,
      hubId: json.hub_id,
      scopes: Array.isArray(json.scopes) ? json.scopes.filter((s) => typeof s === 'string') : [],
    };
  }

  private async send(path: string, init: RequestInit): Promise<Response> {
    try {
      return await this.doFetch(new URL(path, this.cfg.apiBaseUrl), {
        ...init,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      // Deliberately drops the underlying error: it can contain the request URL or body.
      throw new HubSpotApiError(0, 'network_error', 'Could not reach HubSpot');
    }
  }

  private async toError(res: Response): Promise<HubSpotApiError> {
    const json = (await res.json().catch(() => null)) as {
      error?: string;
      status?: string;
    } | null;
    // Only the machine code is kept. The message text from HubSpot may echo request details.
    return new HubSpotApiError(
      res.status,
      json?.error ?? json?.status ?? `http_${res.status}`,
      `HubSpot request failed (${res.status})`,
    );
  }
}

/**
 * Marketplace installs finish by sending the user back to `returnUrl`. It comes from the query
 * string, so only genuine HubSpot hosts are accepted (open-redirect guard).
 */
export function isHubSpotReturnUrl(value: string | undefined): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      (url.hostname === 'hubspot.com' || url.hostname.endsWith('.hubspot.com'))
    );
  } catch {
    return false;
  }
}
