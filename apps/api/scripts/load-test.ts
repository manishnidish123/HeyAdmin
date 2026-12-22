/**
 * Dependency-free load test for the API. Seeds one company (admin session + N leads) directly in
 * the database, then drives a read-heavy mix of requests with a fixed number of concurrent workers
 * and reports latency percentiles and error rates. Exits non-zero when a threshold is broken.
 *
 *   pnpm load:test --url http://localhost:3003 --duration 30 --concurrency 20
 *
 * Run it against a LOCAL or STAGING stack only, never production. The target API must be started
 * with a high API_RATE_LIMIT_PER_MINUTE (e.g. 1000000), otherwise the per-IP limiter answers 429
 * (which is reported separately and counted as a failure unless --allow-429).
 */
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { generateToken, hashToken } from '@hey-agent/auth';
import { createDatabase } from '@hey-agent/database';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:3003' },
    origin: { type: 'string', default: 'http://localhost:5173' },
    duration: { type: 'string', default: '30' },
    concurrency: { type: 'string', default: '20' },
    leads: { type: 'string', default: '2000' },
    'p95-ms': { type: 'string', default: '400' },
    'max-error-rate': { type: 'string', default: '0.01' },
    production: { type: 'boolean', default: false },
    'allow-429': { type: 'boolean', default: false },
    'keep-data': { type: 'boolean', default: false },
  },
  allowPositionals: true,
});
const baseUrl = values.url!.replace(/\/$/, '');
const durationMs = Number(values.duration) * 1000;
const concurrency = Number(values.concurrency);
const leadCount = Number(values.leads);
const p95Limit = Number(values['p95-ms']);
const maxErrorRate = Number(values['max-error-rate']);

const ownerUrl = process.env.DATABASE_URL;
if (!ownerUrl)
  throw new Error('DATABASE_URL (owner role) is required to seed the load-test company');
if (
  !/localhost|127\.0\.0\.1|staging|\.test/.test(baseUrl + ownerUrl) &&
  !process.env.LOAD_TEST_I_KNOW
)
  throw new Error(
    'Refusing to run: target does not look local or staging (set LOAD_TEST_I_KNOW=1 to override)',
  );

const owner = createDatabase(ownerUrl);

async function seed() {
  const suffix = randomUUID().slice(0, 8);
  const tenant = await owner.tenant.create({
    data: { name: `Load Test ${suffix}`, slug: `load-${suffix}` },
  });
  const user = await owner.user.create({
    data: {
      email: `load-${suffix}@example.com`,
      name: 'Load Admin',
      passwordHash: 'not-a-real-hash', // never logs in with a password
      emailVerifiedAt: new Date(),
    },
  });
  const member = await owner.tenantMember.create({
    data: { tenantId: tenant.id, userId: user.id, role: 'COMPANY_ADMIN' },
  });
  const token = generateToken();
  await owner.session.create({
    data: {
      tokenHash: hashToken(token),
      userId: user.id,
      expiresAt: new Date(Date.now() + 2 * 3600_000),
    },
  });
  const statuses = ['NEW', 'CONTACTED', 'QUALIFIED'] as const;
  await owner.lead.createMany({
    data: Array.from({ length: leadCount }, (_, i) => ({
      tenantId: tenant.id,
      createdById: member.id,
      firstName: `First${i}`,
      lastName: `Last${i % 97}`,
      companyName: `Company ${i % 211}`,
      city: ['Austin', 'Denver', 'Boston'][i % 3]!,
      status: statuses[i % 3]!,
    })),
  });
  return { tenantId: tenant.id, userId: user.id, token };
}

async function cleanup(tenantId: string, userId: string) {
  // Dependency order; owner role bypasses RLS.
  await owner.$transaction([
    owner.syncJob.deleteMany({ where: { tenantId } }),
    owner.lead.deleteMany({ where: { tenantId } }),
    owner.auditLog.deleteMany({ where: { tenantId } }),
    owner.tenantMember.deleteMany({ where: { tenantId } }),
    owner.session.deleteMany({ where: { userId } }),
    owner.user.deleteMany({ where: { id: userId } }),
    owner.tenant.deleteMany({ where: { id: tenantId } }),
  ]);
}

interface Scenario {
  name: string;
  weight: number;
  run(ctx: { t: string; headers: Record<string, string> }): Promise<Response>;
}

const scenarios: Scenario[] = [
  { name: 'GET /healthz', weight: 2, run: () => fetch(`${baseUrl}/healthz`) },
  {
    name: 'GET /me',
    weight: 10,
    run: ({ headers }) => fetch(`${baseUrl}/api/v1/me`, { headers }),
  },
  {
    name: 'GET dashboard',
    weight: 15,
    run: ({ t, headers }) => fetch(`${baseUrl}/api/v1/t/${t}/dashboard`, { headers }),
  },
  {
    name: 'GET leads (page)',
    weight: 35,
    run: ({ t, headers }) =>
      fetch(
        `${baseUrl}/api/v1/t/${t}/leads?page=${1 + Math.floor(Math.random() * 40)}&pageSize=25`,
        {
          headers,
        },
      ),
  },
  {
    name: 'GET leads (search)',
    weight: 20,
    run: ({ t, headers }) =>
      fetch(`${baseUrl}/api/v1/t/${t}/leads?q=Company%20${Math.floor(Math.random() * 211)}`, {
        headers,
      }),
  },
  {
    name: 'POST lead',
    weight: 8,
    run: ({ t, headers }) =>
      fetch(`${baseUrl}/api/v1/t/${t}/leads`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({
          firstName: 'Load',
          lastName: `Run${randomUUID().slice(0, 6)}`,
          companyName: 'Load Co',
          forceDuplicate: true,
        }),
      }),
  },
  {
    name: 'GET reports',
    weight: 10,
    run: ({ t, headers }) => fetch(`${baseUrl}/api/v1/t/${t}/reports/lead-status`, { headers }),
  },
];
const totalWeight = scenarios.reduce((n, s) => n + s.weight, 0);
const pick = () => {
  let r = Math.random() * totalWeight;
  for (const s of scenarios) if ((r -= s.weight) < 0) return s;
  return scenarios[0]!;
};

interface Stats {
  durations: number[];
  byStatus: Map<number, number>;
  networkErrors: number;
}
const stats = new Map<string, Stats>(
  scenarios.map((s) => [s.name, { durations: [], byStatus: new Map(), networkErrors: 0 }]),
);

const pct = (sorted: number[], p: number) =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]! : 0;

async function main() {
  const { tenantId, userId, token } = await seed();
  console.log(`seeded ${leadCount} leads in company ${tenantId}; target ${baseUrl}`);
  const cookieName = values.production ? '__Host-heyagent_sid' : 'heyagent_sid';
  const headers = {
    cookie: `${cookieName}=${token}`,
    origin: values.origin!,
    'x-heyagent-csrf': '1',
  };
  try {
    // Warm-up and sanity check: a broken seed would otherwise look like a 100% error rate.
    const probe = await fetch(`${baseUrl}/api/v1/t/${tenantId}/dashboard`, { headers });
    if (probe.status !== 200)
      throw new Error(`probe failed with ${probe.status}; is the API using this database?`);

    const stopAt = Date.now() + durationMs;
    const startedAt = Date.now();
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (Date.now() < stopAt) {
          const scenario = pick();
          const s = stats.get(scenario.name)!;
          const t0 = performance.now();
          try {
            const res = await scenario.run({ t: tenantId, headers });
            await res.arrayBuffer();
            s.durations.push(performance.now() - t0);
            s.byStatus.set(res.status, (s.byStatus.get(res.status) ?? 0) + 1);
          } catch {
            s.networkErrors++;
          }
        }
      }),
    );
    const elapsed = (Date.now() - startedAt) / 1000;

    let total = 0;
    let bad = 0;
    let limited = 0;
    const all: number[] = [];
    console.log('\nscenario                 count    p50     p95     p99     max   non-2xx');
    for (const [name, s] of stats) {
      const sorted = [...s.durations].sort((a, b) => a - b);
      const count = sorted.length + s.networkErrors;
      let nonOk = s.networkErrors;
      for (const [status, n] of s.byStatus) {
        if (status === 429) limited += n;
        if (status >= 400 && !(status === 409 || status === 429)) nonOk += n;
        if (status >= 500) bad += n;
      }
      bad += s.networkErrors;
      total += count;
      all.push(...sorted);
      console.log(
        `${name.padEnd(22)} ${String(count).padStart(7)} ${pct(sorted, 50).toFixed(0).padStart(6)}ms ${pct(sorted, 95).toFixed(0).padStart(6)}ms ${pct(sorted, 99).toFixed(0).padStart(6)}ms ${pct(sorted, 100).toFixed(0).padStart(6)}ms ${String(nonOk).padStart(8)}`,
      );
    }
    all.sort((a, b) => a - b);
    const p95 = pct(all, 95);
    const errorRate = total ? bad / total : 0;
    console.log(
      `\nrequests ${total} in ${elapsed.toFixed(1)}s = ${(total / elapsed).toFixed(0)} req/s | p50 ${pct(all, 50).toFixed(0)}ms p95 ${p95.toFixed(0)}ms p99 ${pct(all, 99).toFixed(0)}ms | 5xx/network error rate ${(errorRate * 100).toFixed(2)}% | 429s ${limited}`,
    );
    const failures: string[] = [];
    if (p95 > p95Limit) failures.push(`p95 ${p95.toFixed(0)}ms > ${p95Limit}ms`);
    if (errorRate > maxErrorRate) failures.push(`error rate above ${maxErrorRate * 100}%`);
    if (limited > 0 && !values['allow-429'])
      failures.push('rate limiter answered 429 (raise API_RATE_LIMIT_PER_MINUTE on the target)');
    if (failures.length) {
      console.error(`\nFAILED: ${failures.join('; ')}`);
      process.exitCode = 1;
    } else console.log('\nPASSED');
  } finally {
    if (!values['keep-data']) await cleanup(tenantId, userId);
    await owner.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
