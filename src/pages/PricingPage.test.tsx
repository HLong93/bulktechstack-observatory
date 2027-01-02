// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { useBilling } from '../billing';

type BillingState = ReturnType<typeof useBilling>;
const billingMock = vi.fn<() => BillingState>();

vi.mock('../billing', () => ({
  useBilling: () => billingMock(),
  checkout: vi.fn(),
  claimRecovery: vi.fn(async () => ({ ok: false })),
}));

import { StaticPage } from '../StaticPage';
import { PricingPage } from './PricingPage';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeBilling(overrides: Partial<BillingState> = {}): BillingState {
  return {
    phase: 'loaded',
    ready: true,
    products: ['csv'],
    grants: [],
    access: [],
    credits: 0,
    mode: 'live',
    account: null,
    opening: false,
    returning: false,
    ...overrides,
  };
}

describe('APP-06 + BT2: /pricing/ unbuyable tier cleanup, waitlist row, and CSV file reminder', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    billingMock.mockReturnValue(makeBilling());
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
  });

  it('removes unbuyable Pro/Agency cards, monthly/yearly toggle, and residual monthly prices from matrix', async () => {
    await act(async () => {
      root.render(createElement(PricingPage, { onNavigate: vi.fn() }));
    });

    const text = container.textContent ?? '';
    // Unbuyable prices and billing-cycle toggle must be gone
    expect(text).not.toContain('$40.83');
    expect(text).not.toContain('$49');
    expect(text).not.toContain('$490');
    expect(text).not.toContain('$82.50');
    expect(text).not.toContain('$99');
    expect(text).not.toContain('$990');
    expect(text).not.toContain('/mo');
    expect(text).not.toContain('Yearly · 2 mo free');
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    expect(container.querySelector('.pricing-planned')).toBeNull();

    // Capability matrix compares only Free and CSV Pack
    const headers = Array.from(container.querySelectorAll('.pricing-matrix thead th')).map((th) =>
      th.textContent?.trim()
    );
    expect(headers).toEqual(['Capability', 'Free ($0)', 'CSV Pack ($29 once)']);
    const bodyRows = Array.from(container.querySelectorAll('.pricing-matrix tbody tr'));
    expect(bodyRows.length).toBeGreaterThan(5);
    for (const row of bodyRows) {
      expect(row.querySelectorAll('td')).toHaveLength(3);
    }
  });

  it('keeps a single low-weight waitlist row pointing to /contact/?topic=launch and retains the compare link', async () => {
    const onNavigate = vi.fn();
    await act(async () => {
      root.render(createElement(PricingPage, { onNavigate }));
    });

    const text = container.textContent ?? '';
    expect(text).toContain('Need 1,000+ domains/run? Join waitlist');
    expect(text.toLowerCase()).toMatch(/pro.*agency.*not yet on sale|not yet available/);

    const waitlistLinks = Array.from(
      container.querySelectorAll<HTMLAnchorElement>('a[href="/contact/?topic=launch"]')
    );
    expect(waitlistLinks).toHaveLength(1);
    expect(waitlistLinks[0].textContent?.trim()).toBe('Join waitlist');

    const compareLink = container.querySelector<HTMLAnchorElement>('a[href="/compare/#roi"]');
    expect(compareLink).not.toBeNull();

    // No default-checked checkboxes or fake subscription buttons
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);

    await act(async () => {
      waitlistLinks[0].click();
    });
    expect(onNavigate).toHaveBeenCalledWith('/contact/?topic=launch');
  });

  it('BT2 + HLO-1524: keeps local CSV guidance across checkout states, collapses guest email under buy CTA with clarity mask, and promotes annual benchmark above capability matrix', async () => {
    const localCsvNote =
      'Your CSV stays local on your device—just re-select it after checkout to run all 250 rows in one pass';

    // 1. Checkout available, 0 credits
    billingMock.mockReturnValue(makeBilling({ credits: 0, ready: true, phase: 'loaded' }));
    await act(async () => {
      root.render(createElement(PricingPage, { onNavigate: vi.fn() }));
    });
    expect(container.textContent).toContain('Enrich 1,250 CRM Accounts for $29 Once—Not $3,540/Year.');
    expect(container.textContent).toContain(localCsvNote);
    expect(container.textContent).toContain('USD once, before tax');
    expect(container.textContent).toContain('5 × 250');
    expect(container.textContent).toContain('Unlock 5 × 250-Domain Batches — $29 Once');
    expect(container.textContent).toContain('No account required. Activates instantly in this browser.');

    const emailDisclosure = container.querySelector('details.pack-email-disclosure');
    expect(emailDisclosure).not.toBeNull();
    expect(emailDisclosure?.hasAttribute('open')).toBe(false);
    const emailInput = emailDisclosure?.querySelector('#bts-guest-email');
    expect(emailInput).not.toBeNull();
    expect(emailInput?.getAttribute('data-clarity-mask')).toBe('true');

    // Buy button must precede collapsed email disclosure in DOM order
    const buyBtn = container.querySelector('button.pack-buy')!;
    expect(buyBtn.compareDocumentPosition(emailDisclosure!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Annual competitor spend benchmark must appear BEFORE the 14-row capability matrix
    const annualBlock = container.querySelector('[data-testid="pricing-annual-compare"]')!;
    const matrixTable = container.querySelector('.pricing-matrix')!;
    expect(annualBlock.compareDocumentPosition(matrixTable) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(container.querySelector('a[href="/api/pay/account"]')).not.toBeNull();
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    expect(container.textContent).not.toMatch(/Sign in with Google before paying/i);
    expect(container.textContent).not.toMatch(/automatically restor|saved your file|file is persisted/i);

    // 2. Active user with remaining credits
    billingMock.mockReturnValue(makeBilling({ credits: 3, ready: true, phase: 'loaded' }));
    await act(async () => {
      root.render(createElement(PricingPage, { onNavigate: vi.fn() }));
    });
    expect(container.textContent).toContain(localCsvNote);
    expect(container.textContent).toContain('Buy 5 more batches · $29 once');

    // 3. Checkout unavailable / loading — local CSV guidance still always visible
    billingMock.mockReturnValue(makeBilling({ ready: false, products: [], phase: 'loaded' }));
    await act(async () => {
      root.render(createElement(PricingPage, { onNavigate: vi.fn() }));
    });
    expect(container.textContent).toContain(localCsvNote);
    expect(container.textContent).toContain('Checkout is temporarily unavailable');
  });

  it('HLO-1511: emits pricing_view, sample_open, and checkout_click micro-funnel events with zero PII', async () => {
    const events: Array<{ name: string; path: string; props: Record<string, unknown>; sid: string }> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/events' && init?.body) {
        events.push(JSON.parse(String(init.body)));
      }
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const onLaunchIndustryDemo = vi.fn();
      await act(async () => {
        root.render(
          createElement(PricingPage, {
            onNavigate: vi.fn(),
            onLaunchIndustryDemo,
          })
        );
      });
      expect(events.some((e) => e.name === 'pricing_view' && e.props.surface === 'pricing_page')).toBe(true);

      const demoBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Try 10-domain AI SaaS demo first')
      );
      await act(async () => {
        demoBtn!.click();
      });
      expect(onLaunchIndustryDemo).toHaveBeenCalledWith('ai-saas-10');
      expect(events.some((e) => e.name === 'sample_open' && e.props.source === 'industry_demo')).toBe(true);

      const buyBtn = container.querySelector<HTMLButtonElement>('button.pack-buy')!;
      await act(async () => {
        buyBtn.click();
      });
      expect(events.some((e) => e.name === 'checkout_click' && e.props.surface === 'pricing_page')).toBe(true);
      for (const e of events) {
        expect(e.sid).toBe('');
        expect(e.path).toBe('/pricing/');
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('prerenders full /pricing/ static HTML with price anchors, comparison table, and watermark-free sample preview', () => {
    const html = renderToStaticMarkup(createElement(StaticPage, { path: '/pricing/' }));
    const div = document.createElement('div');
    div.innerHTML = html;
    const text = div.textContent ?? '';
    expect(text.length).toBeGreaterThan(2000);
    expect(div.querySelector('#csv-pack')).not.toBeNull();
    expect(text).toContain('$29');
    expect(text).toContain('5 × 250');
    expect(text).toContain('Free ($0)');
    expect(text).toContain('CSV Pack ($29 once)');
    expect(text).toContain('accounts-sample.csv');
    expect(text).toContain('Watermark-free');
    expect(text).not.toContain('Enable JavaScript');
  });
});
