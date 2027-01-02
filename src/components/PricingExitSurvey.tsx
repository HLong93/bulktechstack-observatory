import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import {
  EXIT_SURVEY_MIN_DWELL_MS,
  EXIT_SURVEY_OPTIONS,
  PRICING_CHECKOUT_CLICK_EVENT,
  hasExitSurveyTriggered,
  markExitSurveyState,
  trackPricingExitSurvey,
  type ExitSurveyReason,
  type PricingSurface,
} from '../analytics/pricingMicroscope';
import './pricingMicroscope.css';

export interface PricingExitSurveyProps {
  surface: Extract<PricingSurface, 'pricing_page' | 'limit_card' | 'workbench_paywall'>;
  path?: string;
  suppressed?: boolean;
  minDwellMs?: number;
  thanksDismissMs?: number;
}

type SurveyPhase = 'hidden' | 'open' | 'thanks' | 'closed';

export function PricingExitSurvey({
  surface,
  path,
  suppressed = false,
  minDwellMs = EXIT_SURVEY_MIN_DWELL_MS,
  thanksDismissMs = 1600,
}: PricingExitSurveyProps) {
  const [phase, setPhase] = useState<SurveyPhase>('hidden');
  const [dwellElapsed, setDwellElapsed] = useState(false);
  const [buyClicked, setBuyClicked] = useState(false);
  const triggeredRef = useRef(false);
  const thanksTimerRef = useRef<number | undefined>(undefined);
  const maxScrollYRef = useRef(0);
  const lastScrollYRef = useRef(0);

  const isSuppressed = suppressed || buyClicked;

  // Listen for checkout CTA clicks anywhere on the page to immediately suppress
  useEffect(() => {
    const onCheckoutClick = () => {
      setBuyClicked(true);
      setPhase((curr) => (curr === 'open' ? 'closed' : curr));
    };
    window.addEventListener(PRICING_CHECKOUT_CLICK_EVENT, onCheckoutClick);
    return () => {
      window.removeEventListener(PRICING_CHECKOUT_CLICK_EVENT, onCheckoutClick);
    };
  }, []);

  // Immediately hide if caller suppresses while open
  useEffect(() => {
    if (isSuppressed) {
      setPhase((curr) => (curr === 'open' ? 'closed' : curr));
    }
  }, [isSuppressed]);

  // Dwell timer: never interrupt before minDwellMs (default 15s)
  useEffect(() => {
    if (isSuppressed || hasExitSurveyTriggered()) return;
    const timer = window.setTimeout(() => {
      setDwellElapsed(true);
    }, minDwellMs);
    return () => window.clearTimeout(timer);
  }, [isSuppressed, minDwellMs]);

  // Track max scroll depth throughout dwell so mobile scroll-back triggers cleanly
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const initialY = window.scrollY || 0;
    maxScrollYRef.current = initialY;
    lastScrollYRef.current = initialY;
    const recordScroll = () => {
      const y = window.scrollY || 0;
      if (y > maxScrollYRef.current) maxScrollYRef.current = y;
      lastScrollYRef.current = y;
    };
    window.addEventListener('scroll', recordScroll, { passive: true });
    return () => window.removeEventListener('scroll', recordScroll);
  }, []);

  // Attach exit-intent listeners only after dwell threshold is reached
  useEffect(() => {
    if (!dwellElapsed || isSuppressed || phase !== 'hidden' || hasExitSurveyTriggered()) {
      return;
    }

    const openSurvey = () => {
      if (triggeredRef.current || isSuppressed || hasExitSurveyTriggered()) return;
      triggeredRef.current = true;
      markExitSurveyState('shown');
      setPhase('open');
    };

    const onMouseLeave = (event: MouseEvent) => {
      if (event.clientY <= 12) openSurvey();
    };

    const onMouseOut = (event: MouseEvent) => {
      if (!event.relatedTarget && event.clientY <= 12) openSurvey();
    };

    const onScroll = () => {
      const y = window.scrollY || 0;
      const prev = lastScrollYRef.current;
      if (y > maxScrollYRef.current) maxScrollYRef.current = y;
      const upwardDelta = prev - y;
      lastScrollYRef.current = y;
      const retreatedFromDepth =
        maxScrollYRef.current >= 240 &&
        maxScrollYRef.current - y >= 140 &&
        (y <= 160 || upwardDelta >= 60);
      if (retreatedFromDepth) openSurvey();
    };

    document.addEventListener('mouseleave', onMouseLeave);
    document.addEventListener('mouseout', onMouseOut);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      document.removeEventListener('mouseleave', onMouseLeave);
      document.removeEventListener('mouseout', onMouseOut);
      window.removeEventListener('scroll', onScroll);
    };
  }, [dwellElapsed, isSuppressed, phase]);

  // Escape closes the open card
  useEffect(() => {
    if (phase !== 'open') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        markExitSurveyState('dismissed');
        setPhase('closed');
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [phase]);

  // Clean up auto-dismiss timer on unmount
  useEffect(() => {
    return () => {
      if (thanksTimerRef.current !== undefined) {
        window.clearTimeout(thanksTimerRef.current);
      }
    };
  }, []);

  if (phase !== 'open' && phase !== 'thanks') return null;

  const handleClose = () => {
    markExitSurveyState('dismissed');
    setPhase('closed');
  };

  const handleSelectReason = (reason: ExitSurveyReason) => {
    trackPricingExitSurvey(reason, surface, path);
    markExitSurveyState('submitted');
    setPhase('thanks');
    if (thanksTimerRef.current !== undefined) {
      window.clearTimeout(thanksTimerRef.current);
    }
    thanksTimerRef.current = window.setTimeout(() => {
      setPhase('closed');
    }, thanksDismissMs);
  };

  return (
    <aside
      className="bts-exit-survey"
      aria-label="Quick pricing feedback"
      data-testid="pricing-exit-survey"
      data-surface={surface}
    >
      <div className="bts-exit-survey-head">
        <p className="bts-exit-survey-title">
          Quick 1-tap question: What held you back?
        </p>
        <button
          type="button"
          className="bts-exit-survey-close"
          onClick={handleClose}
          aria-label="Close feedback prompt"
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      {phase === 'thanks' ? (
        <p role="status" className="bts-exit-survey-thanks">
          Thanks — noted!
        </p>
      ) : (
        <div className="bts-exit-survey-pills" role="group" aria-label="What held you back?">
          {EXIT_SURVEY_OPTIONS.map((option) => (
            <button
              key={option.reason}
              type="button"
              className="bts-exit-survey-pill"
              data-reason={option.reason}
              onClick={() => handleSelectReason(option.reason)}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}

export default PricingExitSurvey;
