import { LEAD_ID_PROPERTY, PROPERTY_GROUP } from './mapping';

/** Version segment for CRM endpoints (HubSpot's date-based API versioning). */
const CRM = '/crm/objects/2026-09/contacts';
const PROPS = '/crm/properties/2026-09/contacts';

export type ErrorKind = 'auth' | 'rate_limited' | 'retryable' | 'permanent';

export class HubSpotRequestError extends Error {
  constructor(
    readonly kind: ErrorKind,
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfterMs?: number,
    readonly correlationId?: string,
  ) {
    super(message);
    this.name = 'HubSpotRequestError';
  }
}

export interface HubSpotApiConfig {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** Keeps stored errors short and free of anything token-shaped. */
export function redact(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/\b(?:pat|na\d)-[A-Za-z0-9-]{10,}\b/g, '[redacted]')
    .slice(0, 300);
}

function classify(status: number): ErrorKind {
  if (status === 401) return 'auth';
  if (status === 429) return 'rate_limited';
  if (status === 408 || status >= 500) return 'retryable';
  return 'permanent';
}

/**
 * Minimal HubSpot CRM client for contacts. It only knows how to talk HTTP and classify failures;
 * which token to use and when to retry is decided by the caller.
 */
export class HubSpotContacts {
  private readonly fetchImpl: typeof fetch;
  constructor(private readonly config: HubSpotApiConfig) {
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  private async request<T>(
    method: string,
    path: string,
    token: string,
    body?: unknown,
  ): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.config.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.config.timeoutMs ?? 15_000),
      });
    } catch (err) {
      const timeout = err instanceof Error && err.name === 'TimeoutError';
      throw new HubSpotRequestError(
        'retryable',
        0,
        timeout ? 'TIMEOUT' : 'NETWORK',
        timeout ? 'HubSpot did not respond in time' : 'Could not reach HubSpot',
      );
    }
    if (res.ok) return (res.status === 204 ? undefined : await res.json()) as T;

    const data = (await res.json().catch(() => null)) as {
      category?: string;
      message?: string;
      correlationId?: string;
    } | null;
    const retryAfter = Number(res.headers.get('retry-after'));
    throw new HubSpotRequestError(
      classify(res.status),
      res.status,
      data?.category ?? `HTTP_${res.status}`,
      redact(data?.message ?? `HubSpot returned ${res.status}`),
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined,
      data?.correlationId,
    );
  }

  /** Creates or updates the contact identified by our unique lead ID: safe to repeat. */
  async upsert(token: string, leadId: string, properties: Record<string, string>) {
    const res = await this.request<{ results: { id: string }[] }>(
      'POST',
      `${CRM}/batch/upsert`,
      token,
      { inputs: [{ idProperty: LEAD_ID_PROPERTY, id: leadId, properties }] },
    );
    const id = res.results?.[0]?.id;
    if (!id)
      throw new HubSpotRequestError(
        'retryable',
        200,
        'EMPTY_RESULT',
        'HubSpot returned no contact',
      );
    return id;
  }

  async update(token: string, contactId: string, properties: Record<string, string>) {
    await this.request('PATCH', `${CRM}/${encodeURIComponent(contactId)}`, token, { properties });
  }

  async get(token: string, contactId: string, properties: string[]) {
    const qs = new URLSearchParams({ properties: properties.join(',') });
    const res = await this.request<{ properties?: Record<string, string | null> }>(
      'GET',
      `${CRM}/${encodeURIComponent(contactId)}?${qs}`,
      token,
    );
    return res.properties ?? {};
  }

  /** True if the property exists. */
  async propertyExists(token: string, name: string): Promise<boolean> {
    try {
      await this.request('GET', `${PROPS}/${encodeURIComponent(name)}`, token);
      return true;
    } catch (err) {
      if (err instanceof HubSpotRequestError && err.status === 404) return false;
      throw err;
    }
  }

  async createGroup(token: string): Promise<void> {
    try {
      await this.request('POST', `${PROPS}/groups`, token, {
        name: PROPERTY_GROUP,
        label: 'Hey! Agent',
        displayOrder: -1,
      });
    } catch (err) {
      if (err instanceof HubSpotRequestError && err.status === 409) return; // already there
      throw err;
    }
  }

  async createProperty(
    token: string,
    def: { name: string; label: string; unique?: boolean },
  ): Promise<void> {
    try {
      await this.request('POST', PROPS, token, {
        name: def.name,
        label: def.label,
        type: 'string',
        fieldType: 'text',
        groupName: PROPERTY_GROUP,
        ...(def.unique ? { hasUniqueValue: true } : {}),
      });
    } catch (err) {
      if (err instanceof HubSpotRequestError && err.status === 409) return; // raced with another worker
      throw err;
    }
  }
}

export const MANAGED_PROPERTIES = [
  { name: LEAD_ID_PROPERTY, label: 'Hey! Agent lead ID', unique: true },
  { name: 'hey_agent_lead_status', label: 'Hey! Agent lead status' },
  { name: 'hey_agent_lead_source', label: 'Hey! Agent lead source' },
  { name: 'hey_agent_assigned_agent', label: 'Hey! Agent assigned agent' },
  { name: 'hey_agent_territory', label: 'Hey! Agent territory' },
];

/** Creates whichever Hey! Agent properties are missing. Idempotent. */
export async function ensureProperties(api: HubSpotContacts, token: string): Promise<string[]> {
  const created: string[] = [];
  let groupReady = false;
  for (const def of MANAGED_PROPERTIES) {
    if (await api.propertyExists(token, def.name)) continue;
    if (!groupReady) {
      await api.createGroup(token);
      groupReady = true;
    }
    await api.createProperty(token, def);
    created.push(def.name);
  }
  return created;
}
