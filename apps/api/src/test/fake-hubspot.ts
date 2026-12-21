import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const FAKE_CLIENT_ID = 'test-client-id';
export const FAKE_CLIENT_SECRET = 'test-client-secret';
const STANDARD_PROPS = [
  'firstname',
  'lastname',
  'email',
  'phone',
  'company',
  'address',
  'city',
  'state',
  'zip',
  'country',
];
const ALL_SCOPES = [
  'oauth',
  'crm.objects.contacts.read',
  'crm.objects.contacts.write',
  'crm.schemas.contacts.read',
  'crm.schemas.contacts.write',
];

interface Grant {
  hubId: number;
  scopes: string[];
}

/**
 * In-process stand-in for HubSpot's OAuth endpoints with per-portal state: single-use auth
 * codes, rotating access tokens, revocable refresh tokens, plus failure injection. Used so tests
 * exercise the real HTTP client without touching the network.
 */
export class FakeHubSpot {
  private server!: Server;
  baseUrl = '';
  private seq = 0;
  private codes = new Map<string, Grant>();
  private refreshTokens = new Map<string, { hubId: number; revoked: boolean; scopes: string[] }>();
  /** Valid access tokens -> portal. */
  private accessTokens = new Map<string, number>();

  codeExchanges = 0;
  refreshCalls = 0;
  uninstalled: { hubId: number; token: string }[] = [];
  /** Next N calls of this kind fail with the given status. */
  private failures: { kind: 'token' | 'refresh' | 'uninstall'; status: number }[] = [];
  refreshDelayMs = 0;

  // ── CRM contacts, per portal ──
  private groupSet = new Set<string>();
  private props = new Map<number, Set<string>>();
  private uniqueProps = new Map<number, Set<string>>();
  private contacts = new Map<number, Map<string, Record<string, string>>>();
  private contactFailures: { status: number; retryAfter?: number }[] = [];
  /** Every CRM call: which portal's token made it. */
  crmCalls: { method: string; path: string; hubId: number }[] = [];

  /** Next N contact calls fail with this status (optionally with Retry-After seconds). */
  failContacts(status: number, count = 1, retryAfter?: number): void {
    for (let i = 0; i < count; i++)
      this.contactFailures.push(retryAfter ? { status, retryAfter } : { status });
  }
  /** Contacts currently stored in a portal, keyed by HubSpot contact ID. */
  contactsOf(hubId: number): Map<string, Record<string, string>> {
    return this.contacts.get(hubId) ?? new Map();
  }
  deleteContact(hubId: number, id: string): void {
    this.contacts.get(hubId)?.delete(id);
  }
  setContactProperty(hubId: number, id: string, name: string, value: string): void {
    const contact = this.contacts.get(hubId)?.get(id);
    if (contact) contact[name] = value;
  }
  /** Invalidates the portal's access tokens so the next call gets 401 until it refreshes. */
  expireAccessTokens(hubId: number): void {
    for (const [t, id] of this.accessTokens) if (id === hubId) this.accessTokens.delete(t);
  }
  propertiesOf(hubId: number): Set<string> {
    return this.portalProps(hubId);
  }
  private portalProps(hubId: number): Set<string> {
    let p = this.props.get(hubId);
    if (!p) {
      p = new Set(STANDARD_PROPS);
      this.props.set(hubId, p);
    }
    return p;
  }
  private portalContacts(hubId: number) {
    let c = this.contacts.get(hubId);
    if (!c) this.contacts.set(hubId, (c = new Map()));
    return c;
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.baseUrl = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  /** A fresh authorisation code for a portal, as HubSpot would redirect with. */
  issueCode(hubId: number, scopes: string[] = ALL_SCOPES): string {
    const code = `code-${hubId}-${++this.seq}`;
    this.codes.set(code, { hubId, scopes });
    return code;
  }
  /** Token the portal currently holds (after the last exchange or refresh). */
  currentAccessToken(hubId: number): string | undefined {
    return [...this.accessTokens].reverse().find(([, id]) => id === hubId)?.[0];
  }
  refreshTokenFor(hubId: number): string | undefined {
    return [...this.refreshTokens].find(([, v]) => v.hubId === hubId)?.[0];
  }
  revoke(hubId: number): void {
    for (const v of this.refreshTokens.values()) if (v.hubId === hubId) v.revoked = true;
  }
  failNext(kind: 'token' | 'refresh' | 'uninstall', status = 500): void {
    this.failures.push({ kind, status });
  }

  private takeFailure(kind: string): number | undefined {
    const i = this.failures.findIndex((f) => f.kind === kind);
    return i >= 0 ? this.failures.splice(i, 1)[0]!.status : undefined;
  }

  private issue(hubId: number, scopes: string[], refreshToken?: string) {
    const n = ++this.seq;
    const access = `at-${hubId}-${n}`;
    const refresh = refreshToken ?? `rt-${hubId}-${n}`;
    this.accessTokens.set(access, hubId);
    this.refreshTokens.set(refresh, { hubId, revoked: false, scopes });
    return {
      token_type: 'bearer',
      access_token: access,
      refresh_token: refresh,
      expires_in: 1800,
      hub_id: hubId,
      scopes,
    };
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const send = (status: number, body?: unknown, headers?: Record<string, string>) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const form = new URLSearchParams(Buffer.concat(chunks).toString());
    const url = req.url ?? '';

    if (req.method === 'POST' && url === '/oauth/2026-09/token') {
      if (
        form.get('client_id') !== FAKE_CLIENT_ID ||
        form.get('client_secret') !== FAKE_CLIENT_SECRET
      )
        return send(401, { error: 'invalid_client' });
      const grant = form.get('grant_type');
      if (grant === 'authorization_code') {
        this.codeExchanges++;
        const fail = this.takeFailure('token');
        if (fail) return send(fail, { status: 'ERROR', message: 'boom' });
        const g = this.codes.get(form.get('code') ?? '');
        if (!g) return send(400, { status: 'BAD_AUTH_CODE', message: 'bad code' });
        this.codes.delete(form.get('code')!); // single use
        return send(200, this.issue(g.hubId, g.scopes));
      }
      if (grant === 'refresh_token') {
        this.refreshCalls++;
        if (this.refreshDelayMs) await new Promise((r) => setTimeout(r, this.refreshDelayMs));
        const fail = this.takeFailure('refresh');
        if (fail) return send(fail, { status: 'ERROR', message: 'boom' });
        const rt = this.refreshTokens.get(form.get('refresh_token') ?? '');
        if (!rt || rt.revoked)
          return send(400, {
            error: 'invalid_grant',
            status: 'BAD_REFRESH_TOKEN',
            message: 'revoked',
          });
        return send(200, this.issue(rt.hubId, rt.scopes, form.get('refresh_token')!));
      }
      return send(400, { error: 'unsupported_grant_type' });
    }

    if (req.method === 'DELETE' && url === '/appinstalls/2026-09/external-install') {
      const fail = this.takeFailure('uninstall');
      if (fail) return send(fail, { status: 'ERROR' });
      const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
      const hubId = this.accessTokens.get(token);
      if (!hubId) return send(401, { status: 'UNAUTHORIZED' });
      this.uninstalled.push({ hubId, token });
      return send(204);
    }
    if (url.startsWith('/crm/')) return this.handleCrm(req, url, chunks, send);
    send(404, { error: 'not_found' });
  }

  private handleCrm(
    req: IncomingMessage,
    url: string,
    chunks: Buffer[],
    send: (status: number, body?: unknown, headers?: Record<string, string>) => void,
  ) {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    const hubId = this.accessTokens.get(token);
    if (!hubId)
      return send(401, {
        status: 'error',
        category: 'INVALID_AUTHENTICATION',
        message: 'bad token',
      });
    const method = req.method ?? 'GET';
    const [path = '', query = ''] = url.split('?');
    this.crmCalls.push({ method, path, hubId });
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}') as {
      name: string;
      hasUniqueValue?: boolean;
      properties: Record<string, string>;
      inputs: { id: string; idProperty: string; properties: Record<string, string> }[];
    };
    const err = (status: number, category: string, message: string) =>
      send(status, { status: 'error', category, message, correlationId: `corr-${++this.seq}` });

    const propsBase = '/crm/properties/2026-09/contacts';
    const objBase = '/crm/objects/2026-09/contacts';
    const known = this.portalProps(hubId);

    // Property definitions are metadata calls: no failure injection.
    if (path === `${propsBase}/groups` && method === 'POST') {
      const groups = this.groupSet;
      const key = `${hubId}:${body.name}`;
      if (groups.has(key)) return err(409, 'CONFLICT', 'group exists');
      groups.add(key);
      return send(201, { name: body.name });
    }
    if (path === propsBase && method === 'POST') {
      if (known.has(body.name)) return err(409, 'CONFLICT', 'property exists');
      known.add(body.name);
      if (body.hasUniqueValue) {
        let u = this.uniqueProps.get(hubId);
        if (!u) this.uniqueProps.set(hubId, (u = new Set()));
        u.add(body.name);
      }
      return send(201, { name: body.name });
    }
    if (path.startsWith(`${propsBase}/`) && method === 'GET') {
      const name = decodeURIComponent(path.slice(propsBase.length + 1));
      return known.has(name)
        ? send(200, { name })
        : err(404, 'OBJECT_NOT_FOUND', 'no such property');
    }

    const failure = this.contactFailures.shift();
    if (failure)
      return send(
        failure.status,
        { status: 'error', category: 'RATE_LIMITS', message: 'injected failure' },
        failure.retryAfter ? { 'retry-after': String(failure.retryAfter) } : undefined,
      );

    const store = this.portalContacts(hubId);
    const checkProps = (properties: Record<string, string>) => {
      const bad = Object.keys(properties).find((k) => !known.has(k));
      if (bad) return (err(400, 'VALIDATION_ERROR', `Property "${bad}" does not exist`), false);
      return true;
    };
    const emailTaken = (email: string | undefined, exceptId?: string) =>
      !!email &&
      [...store].some(
        ([id, c]) => id !== exceptId && c.email?.toLowerCase() === email.toLowerCase(),
      );

    if (path === `${objBase}/batch/upsert` && method === 'POST') {
      const input = (
        body.inputs as { id: string; idProperty: string; properties: Record<string, string> }[]
      )[0]!;
      if (!this.uniqueProps.get(hubId)?.has(input.idProperty))
        return err(400, 'VALIDATION_ERROR', `${input.idProperty} is not a unique property`);
      if (!checkProps(input.properties)) return;
      const hit = [...store].find(([, c]) => c[input.idProperty] === input.id);
      if (hit) {
        if (emailTaken(input.properties.email, hit[0]))
          return err(409, 'CONFLICT', 'Contact already exists');
        Object.assign(hit[1], input.properties);
        return send(200, { status: 'COMPLETE', results: [{ id: hit[0] }] });
      }
      if (emailTaken(input.properties.email)) return err(409, 'CONFLICT', 'Contact already exists');
      const id = String(10_000 + ++this.seq);
      store.set(id, { ...input.properties, [input.idProperty]: input.id });
      return send(201, { status: 'COMPLETE', results: [{ id }] });
    }
    const m = path.match(new RegExp(`^${objBase}/([^/]+)$`));
    if (m) {
      const id = decodeURIComponent(m[1]!);
      const contact = store.get(id);
      if (!contact) return err(404, 'OBJECT_NOT_FOUND', 'contact not found');
      if (method === 'GET') {
        const wanted = (new URLSearchParams(query).get('properties') ?? '')
          .split(',')
          .filter(Boolean);
        return send(200, {
          id,
          properties: Object.fromEntries(wanted.map((k) => [k, contact[k] ?? null])),
        });
      }
      if (method === 'PATCH') {
        if (!checkProps(body.properties)) return;
        if (emailTaken(body.properties.email, id))
          return err(409, 'CONFLICT', 'Contact already exists');
        Object.assign(contact, body.properties);
        return send(200, { id });
      }
    }
    err(404, 'NOT_FOUND', 'unknown CRM endpoint');
  }
}
