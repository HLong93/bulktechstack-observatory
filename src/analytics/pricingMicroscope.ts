import { resolvePublicRoute } from '../normalizeRoutePath';

export const PRICING_EVENTS_ENDPOINT = '/api/events';
export const PRICING_EXIT_SURVEY_STORAGE_KEY = 'bts_pricing_exit_survey_v1';
export const EXIT_SURVEY_MIN_DWELL_MS = 15_000;
export const PRICING_CHECKOUT_CLICK_EVENT = 'bts:pricing-checkout-click';

export type PricingMicroscopeEventName =
  | 'pricing_view'
  | 'sample_open'
  | 'checkout_click'
  | 'auth_wall_hit'
  | 'waffo_redirect'
  | 'pricing_exit_survey';

export type ExitSurveyReason =
  | 'too_expensive'
  | 'want_sample'
  | 'no_google_login'
  | 'one_time_only'
  | 'just_browsing';

export type AuthWallReason = 'google_sign_in_required' | 'sign_in_required';

export type PricingSurface =
  | 'pricing_page'
  | 'limit_card'
  | 'workbench_paywall'
  | 'deliverable_preview'
  | 'ai_brief'
  | 'watchlist_resweep'
  | 'account_checkout';

export type SampleSource =
  | 'sample_120'
  | 'industry_demo'
  | 'sample_csv'
  | 'deliverable_preview';

export interface PricingEventProps {
  sku?: 'csv';
  surface?: PricingSurface;
  source?: SampleSource;
  reason?: ExitSurveyReason | AuthWallReason;
  site_version_id?: string;
  probe?: 1;
}

export interface ExitSurveyOption {
  reason: 'too_expensive' | 'want_sample' | 'no_google_login' | 'just_browsing';
  label: string;
}

export const EXIT_SURVEY_OPTIONS: readonly ExitSurveyOption[] = [
  { reason: 'too_expensive', label: 'Price feels high' },
  { reason: 'want_sample', label: 'Want to see a full sample first' },
  { reason: 'no_google_login', label: "Don't want to sign in first" },
  { reason: 'just_browsing', label: 'Just exploring for now' },
] as const;

const PRODUCTION_ORIGIN = 'https://bulktechstack.com';
const PRICING_EVENT_NAMES = new Set<string>([
  'pricing_view',
  'sample_open',
  'checkout_click',
  'auth_wall_hit',
  'waffo_redirect',
  'pricing_exit_survey',
]);
const EXIT_REASONS = new Set<string>([
  'too_expensive',
  'want_sample',
  'no_google_login',
  'one_time_only',
  'just_browsing',
]);
const AUTH_REASONS = new Set<string>(['google_sign_in_required', 'sign_in_required']);
const SURFACES = new Set<string>([
  'pricing_page',
  'limit_card',
  'workbench_paywall',
  'deliverable_preview',
  'ai_brief',
  'watchlist_resweep',
  'account_checkout',
]);
const SAMPLE_SOURCES = new Set<string>([
  'sample_120',
  'industry_demo',
  'sample_csv',
  'deliverable_preview',
]);

type MicroscopeWindow = Window & {
  __shipsiteEvents?: Array<{ name: string; path: string; at: string }>;
  __SHIPSITE_EVENT_VERSION__?: string;
  __shipsiteAnalyticsConsent?: boolean;
  __SHIPSITE_ANALYTICS_CONSENT__?: boolean;
  __btsAnalyticsChoice?: boolean;
  __shipsiteProbe?: boolean | number;
  doNotTrack?: string;
};

type ExitSurveyState = 'shown' | 'dismissed' | 'submitted';

function runtime(): MicroscopeWindow {
  return window as MicroscopeWindow;
}

function isLoopbackOrigin(): boolean {
  if (typeof window === 'undefined') return false;
  const { protocol, hostname } = window.location;
  return (protocol === 'http:' || protocol === 'https:') &&
    (hostname === '127.0.0.1' || hostname === 'localhost');
}

function isProductionOrigin(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.origin === PRODUCTION_ORIGIN &&
    window.location.hostname === 'bulktechstack.com';
}

function isVerifiedPreviewOrigin(): boolean {
  if (typeof window === 'undefined') return false;
  const preview = import.meta.env?.VITE_SHIPSITE_PREVIEW_ORIGIN;
  return typeof preview === 'string' &&
    preview.startsWith('https://') &&
    window.location.origin === preview;
}

export function isClientProbe(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return true;
  const marker = runtime().__shipsiteProbe;
  return navigator.webdriver === true ||
    marker === true ||
    marker === 1 ||
    /HeadlessChrome|Playwright|Puppeteer|Selenium|WebDriver|PhantomJS|Lighthouse/i.test(
      navigator.userAgent || ''
    );
}

function hasDeclinedSiteAnalytics(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    const choice = localStorage.getItem('analytics-choice-v3');
    if (choice === 'no') return true;
    if (choice === 'yes') return false;
    return localStorage.getItem('analytics-choice-v2') === 'no' ||
      localStorage.getItem('clarity-choice-v1') === 'no';
  } catch {
    return false;
  }
}

export function canEmitPricingEvent(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const win = runtime();
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean; msDoNotTrack?: string };
  if (
    win.__shipsiteAnalyticsConsent === false ||
    win.__SHIPSITE_ANALYTICS_CONSENT__ === false ||
    win.__btsAnalyticsChoice === false ||
    nav.globalPrivacyControl === true ||
    [nav.doNotTrack, nav.msDoNotTrack, win.doNotTrack].some((v) => /^(1|yes)$/i.test(String(v ?? ''))) ||
    hasDeclinedSiteAnalytics()
  ) {
    return false;
  }

  return isProductionOrigin() || isVerifiedPreviewOrigin() || isLoopbackOrigin();
}

function readVersionId(): string | undefined {
  if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
  const value = runtime().__SHIPSITE_EVENT_VERSION__ ??
    document.documentElement?.dataset?.shipsiteVersionId ??
    document.querySelector<HTMLMetaElement>('meta[name="shipsite-event-version"]')?.content ??
    import.meta.env?.VITE_SHIPSITE_EVENT_VERSION;
  return typeof value === 'string' && value.length <= 64 &&
    /^(?:(?:sv|ver|version|site_version|v)_[a-zA-Z0-9][a-zA-Z0-9_-]{2,47}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.test(value)
    ? value
    : undefined;
}

function sanitizeProps(
  name: PricingMicroscopeEventName,
  raw: PricingEventProps
): PricingEventProps | null {
  const clean: PricingEventProps = {};
  if (raw.sku === 'csv') clean.sku = 'csv';
  if (raw.surface && SURFACES.has(raw.surface)) clean.surface = raw.surface;
  if (name === 'sample_open' && raw.source && SAMPLE_SOURCES.has(raw.source)) {
    clean.source = raw.source;
  }
  if (name === 'auth_wall_hit' && raw.reason && AUTH_REASONS.has(raw.reason)) {
    clean.reason = raw.reason;
  }
  if (name === 'pricing_exit_survey') {
    if (!raw.reason || !EXIT_REASONS.has(raw.reason)) return null;
    clean.reason = raw.reason;
  }
  const version = readVersionId();
  if (version) clean.site_version_id = version;
  if (!isProductionOrigin() || isClientProbe()) {
    clean.probe = 1;
  }
  return clean;
}

export function emitPricingEvent(
  name: PricingMicroscopeEventName,
  props: PricingEventProps = {},
  options: { path?: string; leaving?: boolean } = {}
): boolean {
  try {
    if (!PRICING_EVENT_NAMES.has(name) || !canEmitPricingEvent()) return false;
    const rawPath = options.path ?? (typeof window !== 'undefined' ? window.location.pathname : '/pricing/');
    const path = resolvePublicRoute(rawPath).path;
    const clean = sanitizeProps(name, props);
    if (!clean) return false;

    const win = runtime();
    (win.__shipsiteEvents ??= []).push({ name, path, at: new Date().toISOString() });

    const body = JSON.stringify({ name, path, props: clean, sid: '' });
    const safeBeacon =
      options.leaving === true &&
      !window.location.search &&
      !window.location.hash &&
      window.location.pathname === path &&
      typeof navigator.sendBeacon === 'function';

    let queued = false;
    if (safeBeacon) {
      try {
        queued = navigator.sendBeacon(
          PRICING_EVENTS_ENDPOINT,
          new Blob([body], { type: 'application/json' })
        );
      } catch { /* fall through to fetch */ }
    }
    if (!queued) {
      void fetch(PRICING_EVENTS_ENDPOINT, {
        method: 'POST',
        mode: 'same-origin',
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body,
      }).catch(() => {});
    }
    return true;
  } catch {
    return false;
  }
}

export function trackPricingView(surface: PricingSurface, path?: string): boolean {
  return emitPricingEvent('pricing_view', { sku: 'csv', surface }, { path });
}

export function trackSampleOpen(
  surface: PricingSurface,
  source: SampleSource,
  path?: string
): boolean {
  return emitPricingEvent('sample_open', { sku: 'csv', surface, source }, { path });
}

export function trackCheckoutClick(surface: PricingSurface, path?: string): boolean {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(PRICING_CHECKOUT_CLICK_EVENT));
    }
  } catch { /* ignore */ }
  return emitPricingEvent('checkout_click', { sku: 'csv', surface }, { path });
}

export function trackAuthWallHit(
  surface: PricingSurface,
  reason: AuthWallReason = 'google_sign_in_required',
  path?: string
): boolean {
  return emitPricingEvent('auth_wall_hit', { sku: 'csv', surface, reason }, { path, leaving: true });
}

export function trackWaffoRedirect(
  surface: PricingSurface = 'account_checkout',
  path?: string
): boolean {
  return emitPricingEvent('waffo_redirect', { sku: 'csv', surface }, { path, leaving: true });
}

export function trackPricingExitSurvey(
  reason: ExitSurveyReason,
  surface: PricingSurface = 'pricing_page',
  path?: string
): boolean {
  return emitPricingEvent(
    'pricing_exit_survey',
    { sku: 'csv', surface, reason },
    { path }
  );
}

export function hasExitSurveyTriggered(): boolean {
  try {
    if (typeof sessionStorage === 'undefined') return false;
    return sessionStorage.getItem(PRICING_EXIT_SURVEY_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

export function markExitSurveyState(state: ExitSurveyState): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.setItem(PRICING_EXIT_SURVEY_STORAGE_KEY, state);
  } catch { /* ignore unavailable sessionStorage */ }
}
