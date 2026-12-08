import { useEffect, useRef, useState } from 'react';

// The huge "Xtin Capital" watermark at the bottom of the footer.
// It is drawn outline by outline the first time it scrolls into view, then
// fills in. That happens once per visit: later pages show it already drawn.
// Visitors who turn motion off (or browsers without IntersectionObserver)
// always get the finished words. Decorative only: hidden from screen
// readers and not selectable. Styles: .footer-wordmark in index.css.

let drawnThisVisit = false;

type Phase = 'waiting' | 'drawing' | 'done';

function initialPhase(): Phase {
  if (drawnThisVisit || typeof window === 'undefined') return 'done';
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (reduced || !('IntersectionObserver' in window)) return 'done';
  return 'waiting';
}

export default function FooterWordmark() {
  const ref = useRef<SVGSVGElement>(null);
  const [phase, setPhase] = useState<Phase>(initialPhase);

  useEffect(() => {
    if (phase !== 'waiting' || !ref.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          drawnThisVisit = true;
          setPhase('drawing');
          observer.disconnect();
        }
      },
      { threshold: 0.4 },
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [phase]);

  return (
    <div aria-hidden="true" className="footer-wordmark-wrap">
      <svg ref={ref} className={`footer-wordmark is-${phase}`} focusable="false" aria-hidden="true">
        <text x="50%" y="0.86em" textAnchor="middle">
          Xtin Capital
        </text>
      </svg>
    </div>
  );
}
