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
});
