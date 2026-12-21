import { describe, expect, it } from 'vitest';
import { safeNext } from './safe-redirect';

describe('safeNext', () => {
  it('allows same-site paths', () => {
    expect(safeNext('/accept-invitation?token=abc')).toBe('/accept-invitation?token=abc');
    expect(safeNext('/app/agents')).toBe('/app/agents');
  });
  it.each([null, '', 'https://evil.example', '//evil.example', '/\\evil.example', 'javascript:1'])(
    'falls back for %s',
    (v) => {
      expect(safeNext(v)).toBe('/app');
    },
  );
});
