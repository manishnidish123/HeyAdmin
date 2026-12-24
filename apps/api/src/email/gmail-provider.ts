import nodemailer from 'nodemailer';
import type { EmailMessage, EmailProvider } from './provider';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

export interface GmailCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

/**
 * Sends mail through the Gmail API (HTTPS, so it works on hosts that block outbound SMTP).
 * Uses a long-lived refresh token to get short-lived access tokens, cached in memory only.
 * Secrets and tokens are never logged; errors carry only the HTTP status and Google's error code.
 */
export class GmailEmailProvider implements EmailProvider {
  private accessToken: { value: string; expiresAt: number } | null = null;
  private readonly composer = nodemailer.createTransport({ streamTransport: true, buffer: true });

  constructor(
    private readonly credentials: GmailCredentials,
    private readonly from: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async send(message: EmailMessage): Promise<void> {
    const raw = await this.buildRaw(message);
    let res = await this.post(await this.getAccessToken(), raw);
    if (res.status === 401) {
      // Token revoked or expired early: refresh once and retry.
      this.accessToken = null;
      res = await this.post(await this.getAccessToken(), raw);
    }
    if (!res.ok) throw new Error(`Gmail send failed: ${await describeError(res)}`);
  }

  private async buildRaw(message: EmailMessage): Promise<string> {
    const info = await this.composer.sendMail({ from: this.from, ...message });
    return (info.message as Buffer).toString('base64url');
  }

  private post(accessToken: string, raw: string): Promise<Response> {
    return this.fetchImpl(SEND_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ raw }),
    });
  }

  private async getAccessToken(): Promise<string> {
    const now = Date.now();
    if (this.accessToken && this.accessToken.expiresAt - 60_000 > now)
      return this.accessToken.value;
    const res = await this.fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: this.credentials.clientId,
        client_secret: this.credentials.clientSecret,
        refresh_token: this.credentials.refreshToken,
      }),
    });
    if (!res.ok) throw new Error(`Gmail token refresh failed: ${await describeError(res)}`);
    const body = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) throw new Error('Gmail token refresh failed: no access token returned');
    this.accessToken = {
      value: body.access_token,
      expiresAt: now + (body.expires_in ?? 3600) * 1000,
    };
    return this.accessToken.value;
  }
}

async function describeError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string | { status?: string; message?: string } };
    const code =
      typeof body.error === 'string' ? body.error : (body.error?.status ?? body.error?.message);
    return `HTTP ${res.status}${code ? ` (${code})` : ''}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}
