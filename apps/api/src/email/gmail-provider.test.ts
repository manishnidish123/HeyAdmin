import { describe, expect, it, vi } from 'vitest';
import { GmailEmailProvider } from './gmail-provider';

const credentials = { clientId: 'cid', clientSecret: 'csecret', refreshToken: 'rtoken' };
const message = {
  to: 'agent@example.com',
  subject: 'Verify your email',
  text: 'Link: https://app.example.com/verify#token=abc',
  html: '<p>Link</p>',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('GmailEmailProvider', () => {
  it('refreshes a token, then sends a base64url MIME message', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ access_token: 'at1', expires_in: 3600 }))
      .mockResolvedValueOnce(json({ id: 'm1' }));
    const provider = new GmailEmailProvider(credentials, 'Hey! <me@gmail.com>', fetchMock);

    await provider.send(message);

    const [tokenUrl, tokenInit] = fetchMock.mock.calls[0]!;
    expect(tokenUrl).toBe('https://oauth2.googleapis.com/token');
    const form = new URLSearchParams(String(tokenInit.body));
    expect(form.get('grant_type')).toBe('refresh_token');
    expect(form.get('refresh_token')).toBe('rtoken');

    const [sendUrl, sendInit] = fetchMock.mock.calls[1]!;
    expect(sendUrl).toBe('https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
    expect(sendInit.headers.authorization).toBe('Bearer at1');
    const raw = Buffer.from(JSON.parse(sendInit.body).raw, 'base64url').toString();
    expect(raw).toContain('To: agent@example.com');
    expect(raw).toMatch(/From: "?Hey!"? <me@gmail.com>/);
    expect(raw).toContain('Subject: Verify your email');
  });

  it('reuses the cached access token', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ access_token: 'at1', expires_in: 3600 }))
      .mockResolvedValue(json({ id: 'm' }));
    const provider = new GmailEmailProvider(credentials, 'me@gmail.com', fetchMock);
    await provider.send(message);
    await provider.send(message);
    const tokenCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('oauth2'));
    expect(tokenCalls).toHaveLength(1);
  });

  it('refreshes once and retries when Gmail answers 401', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ access_token: 'old', expires_in: 3600 }))
      .mockResolvedValueOnce(json({ error: { status: 'UNAUTHENTICATED' } }, 401))
      .mockResolvedValueOnce(json({ access_token: 'new', expires_in: 3600 }))
      .mockResolvedValueOnce(json({ id: 'm' }));
    const provider = new GmailEmailProvider(credentials, 'me@gmail.com', fetchMock);
    await provider.send(message);
    expect(fetchMock.mock.calls[3]![1].headers.authorization).toBe('Bearer new');
  });

  it('fails with a safe message when the refresh token is rejected', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ error: 'invalid_grant' }, 400));
    const provider = new GmailEmailProvider(credentials, 'me@gmail.com', fetchMock);
    const error = await provider.send(message).catch((e: Error) => e);
    expect((error as Error).message).toBe('Gmail token refresh failed: HTTP 400 (invalid_grant)');
    expect((error as Error).message).not.toContain('rtoken');
  });

  it('fails when Gmail rejects the message', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ access_token: 'at', expires_in: 3600 }))
      .mockResolvedValueOnce(json({ error: { status: 'PERMISSION_DENIED' } }, 403));
    const provider = new GmailEmailProvider(credentials, 'me@gmail.com', fetchMock);
    await expect(provider.send(message)).rejects.toThrow(
      'Gmail send failed: HTTP 403 (PERMISSION_DENIED)',
    );
  });
});
