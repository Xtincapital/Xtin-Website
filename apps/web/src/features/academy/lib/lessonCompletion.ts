// When does a lesson count as read? See LessonProgressTracker.

/** Minimum time on a lesson before it can count as completed. */
export const MIN_READ_MS = 20_000;

/** Fraction of the page that must be scrolled past when there's no footer. */
const END_FRACTION = 0.9;

export interface ReadState {
  elapsedMs: number;
  scrollY: number;
  viewportHeight: number;
  documentHeight: number;
  /** Footer's top edge relative to the viewport, or null when there's no footer. */
  footerTop: number | null;
}

export function reachedEnd(s: ReadState): boolean {
  if (s.elapsedMs < MIN_READ_MS) return false;
  if (s.footerTop !== null) return s.footerTop <= s.viewportHeight;
  return s.scrollY + s.viewportHeight >= s.documentHeight * END_FRACTION;
}
