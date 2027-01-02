import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from './index';
import {
  EXIT_SURVEY_REASONS,
  PRICING_FUNNEL_EVENTS,
  recordServerPricingEvent,
} from './siteEvents';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const migration = readFileSync(
  new URL('../migrations/0001_shipsite_events.sql', import.meta.url),
  'utf8'
);
const production = 'https://bulktechstack.com';
const preview = 'https://version-0123456789abcdef.hosted.example';
const loopback = 'http://127.0.0.1:4173';
let db: InstanceType<typeof DatabaseSync>;

function makeEnv(extra: Record<string, unknown> = {}) {
  return {
    SHIPSITE_HOSTED_VERSION_ORIGIN: preview,
    SHIPSITE_VERSION_ID: 'ver_bts_hlo1511',
    DB: {
      prepare(sql: string) {
        return {
          bind(...values: unknown[]) {
            return {
              async run() {
                const res = db.prepare(sql).run(...values);
                return { success: true, meta: { changes: Number(res.changes ?? 0) } };
              },
              async first() {
                return db.prepare(sql).get(...values) ?? null;
              },
              async all() {
                return { results: db.prepare(sql).all(...values) };
              },
            };
          },
        };
      },
    },
    ASSETS: { fetch: vi.fn(async () => new Response('Static asset')) },
    ...extra,
  };
}

function post(
  path: '/api/events' | '/api/_site/events',
  body: unknown,
  headers: Record<string, string> = {},
  origin = production,
  env = makeEnv()
) {
  return worker.fetch(
    new Request(origin + path, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    env
  );
}

function rows() {
  return db.prepare('SELECT * FROM shipsite_events ORDER BY rowid').all() as Array<{
    id: string;
    name: string;
    path: string;
    props: string;
    occurred_at: string;
    sid: string;
  }>;
}

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  db.exec(migration);
});

afterEach(() => {
  db.close();
});

describe('HLO-1511: /pricing/ 6-step D1 shipsite_events micro-funnel & exit survey ingestion', () => {
  it('routes /api/events with POST-only guard and rejects GET with 405 no-store', async () => {
    const env = makeEnv();
    const res = await worker.fetch(new Request(production + '/api/events', { method: 'GET' }), env);
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST');
    expect(res.headers.get('Cache-Control')).toContain('no-store');
    expect(rows()).toHaveLength(0);
  });

  it('persists all 6 standard micro-funnel events across /api/events and /api/_site/events with probe=0 and strips PII', async () => {
    const cases: Array<{
      endpoint: '/api/events' | '/api/_site/events';
      name: string;
      props: Record<string, unknown>;
      expectedProps: Record<string, unknown>;
    }> = [
      {
        endpoint: '/api/events',
        name: 'pricing_view',
        props: { sku: 'csv', surface: 'pricing_page', email: 'pii@example.com', domain: 'secret.io' },
        expectedProps: { sku: 'csv', surface: 'pricing_page', site_version_id: 'ver_bts_hlo1511' },
      },
      {
        endpoint: '/api/events',
        name: 'sample_open',
        props: { sku: 'csv', surface: 'pricing_page', source: 'sample_120', freeText: 'drop me' },
        expectedProps: {
          sku: 'csv',
          surface: 'pricing_page',
          source: 'sample_120',
          site_version_id: 'ver_bts_hlo1511',
        },
      },
      {
        endpoint: '/api/_site/events',
        name: 'checkout_click',
        props: { sku: 'csv', surface: 'limit_card', name: 'Alice', ip: '1.2.3.4' },
        expectedProps: { sku: 'csv', surface: 'limit_card', site_version_id: 'ver_bts_hlo1511' },
      },
      {
        endpoint: '/api/_site/events',
        name: 'auth_wall_hit',
        props: { sku: 'csv', surface: 'account_checkout', reason: 'sign_in_required', dob: '1990-01-01' },
        expectedProps: {
          sku: 'csv',
          surface: 'account_checkout',
          reason: 'sign_in_required',
          site_version_id: 'ver_bts_hlo1511',
        },
      },
      {
        endpoint: '/api/events',
        name: 'waffo_redirect',
        props: { sku: 'csv', surface: 'account_checkout', redirect: 'https://checkout.waffo.ai/s' },
        expectedProps: { sku: 'csv', surface: 'account_checkout', site_version_id: 'ver_bts_hlo1511' },
      },
      {
        endpoint: '/api/events',
        name: 'pricing_exit_survey',
        props: {
          sku: 'csv',
          surface: 'pricing_page',
          reason: 'too_expensive',
          comment: 'free text must be dropped',
          email: 'buyer@example.com',
        },
        expectedProps: {
          sku: 'csv',
          surface: 'pricing_page',
          reason: 'too_expensive',
          site_version_id: 'ver_bts_hlo1511',
        },
      },
    ];

    expect(PRICING_FUNNEL_EVENTS.size).toBe(6);

    for (const item of cases) {
      const res = await post(item.endpoint, {
        name: item.name,
        path: '/pricing/?utm_source=google&email=secret@example.com',
        props: item.props,
        sid: 'attempted-sid',
      });
      expect(res.status).toBe(204);
    }

    const saved = rows();
    expect(saved).toHaveLength(6);
    for (let i = 0; i < cases.length; i++) {
      expect(saved[i].name).toBe(cases[i].name);
      expect(saved[i].path).toBe('/pricing/');
      expect(saved[i].sid).toBe('');
      const parsed = JSON.parse(saved[i].props);
      expect(parsed).toEqual(cases[i].expectedProps);
      expect(parsed.probe).toBeUndefined();
      expect(saved[i].props).not.toMatch(/pii@|secret|Alice|1\.2\.3\.4|1990|free text|buyer@|waffo/i);
    }
  });

  it('accepts all 5 fixed exit survey reasons and rejects missing or invalid reasons with 400', async () => {
    for (const reason of EXIT_SURVEY_REASONS) {
      const res = await post('/api/events', {
        name: 'pricing_exit_survey',
        path: '/pricing/',
        props: { sku: 'csv', surface: 'pricing_page', reason },
        sid: '',
      });
      expect(res.status).toBe(204);
    }
    expect(rows()).toHaveLength(5);

    const invalidPayloads = [
      { name: 'pricing_exit_survey', path: '/pricing/', props: { sku: 'csv' }, sid: '' },
      { name: 'pricing_exit_survey', path: '/pricing/', props: { reason: '' }, sid: '' },
      { name: 'pricing_exit_survey', path: '/pricing/', props: { reason: 'custom_free_text' }, sid: '' },
      { name: 'pricing_exit_survey', path: '/pricing/', props: { reason: 'buyer@example.com' }, sid: '' },
      { name: 'pricing_exit_survey', path: '/pricing/', props: { reason: 42 }, sid: '' },
    ];
    for (const payload of invalidPayloads) {
      const res = await post('/api/events', payload);
      expect(res.status).toBe(400);
    }
    // No invalid rows inserted
    expect(rows()).toHaveLength(5);
  });

  it('auto-tags probe=1 on headless UAs, QA headers, preview, and loopback while still blocking http://bulktechstack.com and DNT/GPC', async () => {
    expect(
      (await post('/api/events', { name: 'pricing_view', path: '/pricing/', props: { sku: 'csv' } }, { 'user-agent': 'HeadlessChrome/135' })).status
    ).toBe(204);
    expect(
      (await post('/api/events', { name: 'pricing_view', path: '/pricing/', props: { sku: 'csv' } }, { 'x-shipsite-probe': '1' })).status
    ).toBe(204);
    expect(
      (await post('/api/events', { name: 'pricing_view', path: '/pricing/', props: { sku: 'csv' } }, {}, loopback)).status
    ).toBe(204);
    expect(
      (await post('/api/events', { name: 'pricing_view', path: '/pricing/', props: { sku: 'csv' } }, { 'x-shipsite-qa-visit': 'qa-1' }, preview)).status
    ).toBe(204);

    for (const row of rows()) {
      expect(JSON.parse(row.props).probe).toBe(1);
    }

    // Security & privacy guards remain strict
    expect(
      (await post('/api/events', { name: 'pricing_view', path: '/pricing/', props: {} }, {}, 'http://bulktechstack.com')).status
    ).toBe(403);
    expect(
      (await post('/api/events', { name: 'pricing_view', path: '/pricing/', props: {} }, { dnt: '1' })).status
    ).toBe(403);
    expect(
      (await post('/api/events', { name: 'pricing_view', path: '/pricing/', props: {} }, { 'sec-gpc': '1' })).status
    ).toBe(403);
    expect(rows()).toHaveLength(4);
  });

  it('records server-side waffo_redirect & auth_wall_hit via recordServerPricingEvent and respects privacy opt-out', async () => {
    const env = makeEnv();
    const prodReq = new Request(production + '/api/pay/checkout', {
      method: 'POST',
      headers: { 'user-agent': 'Mozilla/5.0' },
    });
    expect(
      await recordServerPricingEvent(prodReq, env, 'waffo_redirect', {
        sku: 'csv',
        surface: 'account_checkout',
        email: 'never@store.test',
      })
    ).toBe(true);

    const optOutReq = new Request(production + '/api/pay/checkout', {
      method: 'POST',
      headers: { dnt: '1' },
    });
    expect(
      await recordServerPricingEvent(optOutReq, env, 'waffo_redirect', {
        sku: 'csv',
        surface: 'account_checkout',
      })
    ).toBe(false);

    const headlessReq = new Request(production + '/api/pay/checkout', {
      method: 'POST',
      headers: { 'user-agent': 'Playwright/1.50' },
    });
    expect(
      await recordServerPricingEvent(headlessReq, env, 'auth_wall_hit', {
        sku: 'csv',
        surface: 'account_checkout',
        reason: 'sign_in_required',
      })
    ).toBe(true);

    const saved = rows();
    expect(saved).toHaveLength(2);
    expect(saved[0].name).toBe('waffo_redirect');
    expect(JSON.parse(saved[0].props)).toEqual({
      sku: 'csv',
      surface: 'account_checkout',
      site_version_id: 'ver_bts_hlo1511',
    });
    expect(saved[1].name).toBe('auth_wall_hit');
    expect(JSON.parse(saved[1].props)).toEqual({
      probe: 1,
      sku: 'csv',
      surface: 'account_checkout',
      reason: 'sign_in_required',
      site_version_id: 'ver_bts_hlo1511',
    });
  });

  it('records auth_wall_hit only on /api/pay/account?sku=csv and 401 checkout, not voluntary /api/pay/account restore', async () => {
    const env = makeEnv({
      WAFFO_CHECKOUT: JSON.stringify({
        origin: production,
        mode: 'prod',
        store: 'fixture',
        merchant: 'fixture',
      }),
    });

    // Voluntary restore (no sku param) must NOT emit auth_wall_hit
    const restoreRes = await worker.fetch(
      new Request(production + '/api/pay/account', {
        headers: { 'user-agent': 'Mozilla/5.0' },
      }),
      env
    );
    expect(restoreRes.status).toBe(200);
    expect(rows()).toHaveLength(0);

    // Checkout-gated /api/pay/account?sku=csv emits auth_wall_hit
    const gatedRes = await worker.fetch(
      new Request(production + '/api/pay/account?sku=csv', {
        headers: { 'user-agent': 'Mozilla/5.0' },
      }),
      env
    );
    expect(gatedRes.status).toBe(200);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].name).toBe('auth_wall_hit');
    expect(JSON.parse(rows()[0].props)).toMatchObject({
      sku: 'csv',
      surface: 'account_checkout',
      reason: 'google_sign_in_required',
    });

    // Stale confirmation 401 on POST /api/pay/checkout emits auth_wall_hit
    const authFailRes = await worker.fetch(
      new Request(production + '/api/pay/checkout', {
        method: 'POST',
        headers: {
          Origin: production,
          'Content-Type': 'application/json',
          'user-agent': 'Mozilla/5.0',
        },
        body: JSON.stringify({ sku: 'csv', confirmation: 'stale-token' }),
      }),
      env
    );
    expect(authFailRes.status).toBe(401);
    expect(rows()).toHaveLength(2);
    expect(rows()[1].name).toBe('auth_wall_hit');
    expect(JSON.parse(rows()[1].props)).toMatchObject({
      sku: 'csv',
      surface: 'account_checkout',
      reason: 'sign_in_required',
    });
  });
});
