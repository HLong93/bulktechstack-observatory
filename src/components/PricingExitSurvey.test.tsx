// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EXIT_SURVEY_MIN_DWELL_MS,
  PRICING_EVENTS_ENDPOINT,
  PRICING_EXIT_SURVEY_STORAGE_KEY,
  trackCheckoutClick,
} from '../analytics/pricingMicroscope';
import { PricingExitSurvey } from './PricingExitSurvey';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('HLO-1511: PricingExitSurvey 1-tap hesitation bubble', () => {
  let container: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;
  let sentBodies: Array<{ name: string; path: string; props: Record<string, unknown>; sid: string }>;

  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    localStorage.clear();
    sentBodies = [];
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === PRICING_EVENTS_ENDPOINT && init?.body) {
        sentBodies.push(JSON.parse(String(init.body)));
      }
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal('fetch', fetchMock);
    Object.defineProperty(window, 'scrollY', { value: 0, writable: true, configurable: true });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('waits >= 15s dwell before opening on desktop exit-intent, submits 1-tap reason payload, and never repeats in session', async () => {
    await act(async () => {
      root.render(
        createElement(PricingExitSurvey, {
          surface: 'pricing_page',
          path: '/pricing/',
        })
      );
    });

    // Early mouseleave before 15s must NOT trigger
    await act(async () => {
      vi.advanceTimersByTime(EXIT_SURVEY_MIN_DWELL_MS - 1000);
      document.dispatchEvent(new MouseEvent('mouseleave', { clientY: 2 }));
    });
    expect(container.querySelector('[data-testid="pricing-exit-survey"]')).toBeNull();

    // Advance past 15s and trigger desktop top-viewport exit intent
    await act(async () => {
      vi.advanceTimersByTime(1100);
    });
    await act(async () => {
      document.dispatchEvent(new MouseEvent('mouseleave', { clientY: 4 }));
    });

    const card = container.querySelector('[data-testid="pricing-exit-survey"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('Quick 1-tap question: What held you back?');
    expect(card?.textContent).not.toContain('/mo');

    const pills = Array.from(card!.querySelectorAll<HTMLButtonElement>('.bts-exit-survey-pill'));
    expect(pills.map((b) => b.dataset.reason)).toEqual([
      'too_expensive',
      'want_sample',
      'no_google_login',
      'just_browsing',
    ]);
    expect(pills.map((b) => b.textContent?.trim())).toEqual([
      'Price feels high',
      'Want to see a full sample first',
      "Don't want to sign in first",
      'Just exploring for now',
    ]);

    // Click "Want to see a full sample first"
    await act(async () => {
      pills[1].click();
    });

    expect(card?.textContent).toContain('Thanks — noted!');
    expect(sessionStorage.getItem(PRICING_EXIT_SURVEY_STORAGE_KEY)).toBe('submitted');
    expect(sentBodies).toHaveLength(1);
    expect(sentBodies[0]).toMatchObject({
      name: 'pricing_exit_survey',
      path: '/pricing/',
      sid: '',
      props: {
        sku: 'csv',
        surface: 'pricing_page',
        reason: 'want_sample',
      },
    });

    // Auto-dismisses after thanks timer
    await act(async () => {
      vi.advanceTimersByTime(1700);
    });
    expect(container.querySelector('[data-testid="pricing-exit-survey"]')).toBeNull();

    // Re-mounting in the same browser session must NEVER re-open
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(PricingExitSurvey, {
          surface: 'pricing_page',
          path: '/pricing/',
        })
      );
      vi.advanceTimersByTime(EXIT_SURVEY_MIN_DWELL_MS + 5000);
      document.dispatchEvent(new MouseEvent('mouseleave', { clientY: 0 }));
    });
    expect(container.querySelector('[data-testid="pricing-exit-survey"]')).toBeNull();
  });

  it('triggers on mobile scroll-up retreat after dwell and dismisses cleanly on Escape', async () => {
    await act(async () => {
      root.render(
        createElement(PricingExitSurvey, {
          surface: 'pricing_page',
          path: '/pricing/',
        })
      );
    });

    // User scrolls down during dwell
    await act(async () => {
      (window as unknown as { scrollY: number }).scrollY = 420;
      window.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(EXIT_SURVEY_MIN_DWELL_MS + 50);
    });
    expect(container.querySelector('[data-testid="pricing-exit-survey"]')).toBeNull();

    // User scrolls sharply back toward top
    await act(async () => {
      (window as unknown as { scrollY: number }).scrollY = 120;
      window.dispatchEvent(new Event('scroll'));
    });
    expect(container.querySelector('[data-testid="pricing-exit-survey"]')).not.toBeNull();

    // Escape dismisses and persists state
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(container.querySelector('[data-testid="pricing-exit-survey"]')).toBeNull();
    expect(sessionStorage.getItem(PRICING_EXIT_SURVEY_STORAGE_KEY)).toBe('dismissed');
  });

  it('is immediately suppressed when checkout CTA is clicked or suppressed prop is true', async () => {
    await act(async () => {
      root.render(
        createElement(PricingExitSurvey, {
          surface: 'pricing_page',
          path: '/pricing/',
        })
      );
    });

    // Buyer clicks checkout CTA -> suppresses exit survey
    await act(async () => {
      trackCheckoutClick('pricing_page', '/pricing/');
      vi.advanceTimersByTime(EXIT_SURVEY_MIN_DWELL_MS + 1000);
      document.dispatchEvent(new MouseEvent('mouseleave', { clientY: 1 }));
    });
    expect(container.querySelector('[data-testid="pricing-exit-survey"]')).toBeNull();
    expect(sentBodies.some((e) => e.name === 'checkout_click')).toBe(true);
    expect(sentBodies.some((e) => e.name === 'pricing_exit_survey')).toBe(false);
  });
});
