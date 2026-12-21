import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const FAKE_CLIENT_ID = 'test-client-id';
export const FAKE_CLIENT_SECRET = 'test-client-secret';
const ALL_SCOPES = ['oauth', 'crm.objects.contacts.read', 'crm.objects.contacts.write'];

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
    const send = (status: number, body?: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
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
    send(404, { error: 'not_found' });
  }
}
