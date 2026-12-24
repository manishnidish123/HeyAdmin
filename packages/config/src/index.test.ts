import { describe, expect, it } from 'vitest';
import { parseEnv } from './index';

const base = {
  PUBLIC_API_URL: 'https://example.ngrok-free.dev',
  APP_DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
};

describe('parseEnv', () => {
  it('applies defaults', () => {
    const env = parseEnv(base);
    expect(env.API_PORT).toBe(3003);
    expect(env.NODE_ENV).toBe('development');
  });

  it('throws a readable error when required values are missing', () => {
    expect(() => parseEnv({})).toThrow(/PUBLIC_API_URL/);
  });

  it('rejects an invalid public URL', () => {
    expect(() => parseEnv({ ...base, PUBLIC_API_URL: 'not-a-url' })).toThrow(/PUBLIC_API_URL/);
  });

  describe('production guard rails', () => {
    const prod = {
      ...base,
      NODE_ENV: 'production',
      PUBLIC_API_URL: 'https://api.example.com',
      WEB_URL: 'https://app.example.com',
      TRUST_PROXY: '1',
      EMAIL_PROVIDER: 'smtp',
    };

    it('accepts a sound production configuration', () => {
      expect(() => parseEnv(prod)).not.toThrow();
    });

    it.each([
      ['http API URL', { PUBLIC_API_URL: 'http://api.example.com' }, /PUBLIC_API_URL/],
      ['http web URL', { WEB_URL: 'http://app.example.com' }, /WEB_URL/],
      ['no proxy hops', { TRUST_PROXY: '0' }, /TRUST_PROXY/],
      ['console email', { EMAIL_PROVIDER: 'console' }, /EMAIL_PROVIDER/],
      [
        'HubSpot without encryption keys',
        { HUBSPOT_CLIENT_ID: 'id', HUBSPOT_CLIENT_SECRET: 's' },
        /TOKEN_ENCRYPTION_KEYS/,
      ],
      ['HubSpot id without secret', { HUBSPOT_CLIENT_ID: 'id' }, /HUBSPOT_CLIENT_SECRET/],
    ])('rejects %s', (_name, patch, message) => {
      expect(() => parseEnv({ ...prod, ...patch })).toThrow(message);
    });

    it('does not apply these rules in development', () => {
      expect(() => parseEnv({ ...base, EMAIL_PROVIDER: 'console' })).not.toThrow();
    });
  });

  it('strips trailing slashes from public URLs', () => {
    const env = parseEnv({
      ...base,
      PUBLIC_API_URL: 'https://app.example.com/',
      WEB_URL: 'https://app.example.com//',
    });
    expect(env.PUBLIC_API_URL).toBe('https://app.example.com');
    expect(env.WEB_URL).toBe('https://app.example.com');
  });

  describe('gmail email provider', () => {
    const gmail = {
      ...base,
      EMAIL_PROVIDER: 'gmail',
      GMAIL_CLIENT_ID: 'id',
      GMAIL_CLIENT_SECRET: 'secret',
      GMAIL_REFRESH_TOKEN: 'refresh',
    };

    it('accepts a complete gmail configuration', () => {
      expect(parseEnv(gmail).EMAIL_PROVIDER).toBe('gmail');
    });

    it.each(['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN'])(
      'requires %s',
      (key) => {
        expect(() => parseEnv({ ...gmail, [key]: '' })).toThrow(new RegExp(key));
      },
    );
  });
});
