import { describe, expect, it } from 'vitest';
import { defaultBackoffMs } from './processor';
import { MemoryRateLimiter } from './limiter';
import {
  buildProperties,
  DEFAULT_MAPPINGS,
  effectiveMappings,
  HUBSPOT_PROPERTY_NAME,
  statusLabel,
} from './mapping';
import { redact } from './hubspot-api';

const values = {
  firstName: 'Ada',
  lastName: 'Lovelace',
  email: 'ada@example.com',
  phone: '',
  city: null,
  status: 'New',
};

describe('buildProperties', () => {
  it('sends every enabled, non-empty field when creating', () => {
    const { properties } = buildProperties(values, DEFAULT_MAPPINGS, { create: true });
    expect(properties).toEqual({
      firstname: 'Ada',
      lastname: 'Lovelace',
      email: 'ada@example.com',
      hey_agent_lead_status: 'New',
    });
  });

  it('never sends blanks, so an empty field cannot wipe HubSpot data', () => {
    const { properties } = buildProperties(values, DEFAULT_MAPPINGS, { create: true });
    expect(properties).not.toHaveProperty('phone');
    expect(properties).not.toHaveProperty('city');
  });

  it('asks for current values before applying IF_EMPTY on update', () => {
    const first = buildProperties(values, DEFAULT_MAPPINGS, { create: false });
    expect(first.needsExisting.sort()).toEqual(['email', 'firstname', 'lastname']);
    expect(first.properties).toEqual({ hey_agent_lead_status: 'New' });
  });

  it('applies IF_EMPTY, ALWAYS and NEVER on update', () => {
    const mappings = effectiveMappings([
      {
        localField: 'firstName',
        hubspotProperty: 'firstname',
        overwritePolicy: 'ALWAYS',
        enabled: true,
      },
      {
        localField: 'lastName',
        hubspotProperty: 'lastname',
        overwritePolicy: 'NEVER',
        enabled: true,
      },
    ]);
    const { properties } = buildProperties(values, mappings, {
      create: false,
      existing: { firstname: 'Old', lastname: '', email: 'x@y.z' },
    });
    expect(properties.firstname).toBe('Ada'); // ALWAYS
    expect(properties).not.toHaveProperty('lastname'); // NEVER
    expect(properties).not.toHaveProperty('email'); // IF_EMPTY, already set
  });

  it('skips disabled mappings', () => {
    const mappings = effectiveMappings([
      {
        localField: 'email',
        hubspotProperty: 'email',
        overwritePolicy: 'IF_EMPTY',
        enabled: false,
      },
    ]);
    expect(buildProperties(values, mappings, { create: true }).properties).not.toHaveProperty(
      'email',
    );
  });
});

describe('helpers', () => {
  it('overlays stored mappings on the defaults', () => {
    const m = effectiveMappings([
      { localField: 'city', hubspotProperty: 'my_city', overwritePolicy: 'ALWAYS', enabled: true },
    ]);
    expect(m).toHaveLength(DEFAULT_MAPPINGS.length);
    expect(m.find((x) => x.localField === 'city')?.hubspotProperty).toBe('my_city');
  });

  it('validates HubSpot property names', () => {
    expect(HUBSPOT_PROPERTY_NAME.test('hey_agent_x1')).toBe(true);
    for (const bad of ['Bad', '1x', 'a-b', '', 'a b'])
      expect(HUBSPOT_PROPERTY_NAME.test(bad)).toBe(false);
  });

  it('formats statuses', () => expect(statusLabel('NOT_INTERESTED')).toBe('Not interested'));

  it('backs off exponentially with a cap and jitter', () => {
    for (let i = 0; i < 50; i++) {
      const d1 = defaultBackoffMs(1);
      expect(d1).toBeGreaterThanOrEqual(11_250);
      expect(d1).toBeLessThanOrEqual(18_750);
      expect(defaultBackoffMs(20)).toBeLessThanOrEqual(30 * 60_000 * 1.25);
    }
    expect(defaultBackoffMs(3)).toBeGreaterThan(defaultBackoffMs(1) * 2 - 1);
  });

  it('redacts token-shaped text and truncates', () => {
    expect(redact('failed Bearer abc.DEF-123 now')).toBe('failed Bearer [redacted] now');
    expect(redact('x'.repeat(1000))).toHaveLength(300);
  });

  it('memory limiter allows the budget, then reports the wait, per portal', async () => {
    let now = 1_000_000;
    const l = new MemoryRateLimiter(2, () => now);
    expect(await l.acquire(1n)).toBe(0);
    expect(await l.acquire(1n)).toBe(0);
    expect(await l.acquire(1n)).toBe(10_000);
    expect(await l.acquire(2n)).toBe(0);
    now += 10_000;
    expect(await l.acquire(1n)).toBe(0);
  });
});
