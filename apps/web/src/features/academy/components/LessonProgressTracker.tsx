import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../../../contexts/AuthContext';
import progressService from '../../../services/progressService';
import { getLessonInfoFromPath } from '../../../utils/lessonProgress';
import { MIN_READ_MS, reachedEnd } from '../lib/lessonCompletion';

/**
 * Marks a lesson complete once it has actually been read: the reader has
 * spent at least MIN_READ_MS on it AND scrolled to its end (the page footer
 * is in view, or ~90% of the page when there's no footer). It used to mark a
 * lesson complete the moment it opened, so clicking through a course showed
 * 100% without reading anything.
 *
 * Never fires on the Pro lock screen (data-learn-locked) or while signed out.
 */
const LessonProgressTracker = () => {
  const { user } = useAuth();
  const location = useLocation();

  useEffect(() => {
    if (!user) return;
    const lessonInfo = getLessonInfoFromPath(location.pathname);
    if (!lessonInfo) return;

    const openedAt = Date.now();
    let done = false;

    const check = () => {
      if (done) return;
      if (document.querySelector('[data-learn-locked]')) return;
      const footer = document.querySelector('footer');
      const ok = reachedEnd({
        elapsedMs: Date.now() - openedAt,
        scrollY: window.scrollY,
        viewportHeight: window.innerHeight,
        documentHeight: document.documentElement.scrollHeight,
        footerTop: footer ? footer.getBoundingClientRect().top : null,
      });
      if (!ok) return;
      done = true;
      cleanup();
      progressService
        .markLessonCompleted(lessonInfo.moduleSlug, lessonInfo.lessonSlug)
        .then(() => window.dispatchEvent(new CustomEvent('lesson_progress_marked', { detail: lessonInfo })))
        .catch((error) => console.error('Failed to mark lesson as completed:', error));
    };

    const onScroll = () => check();
    const cleanup = () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      clearTimeout(timer);
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    // A short lesson can fit on screen with no scrolling: check again once
    // the minimum reading time has passed.
    const timer = setTimeout(check, MIN_READ_MS + 250);

    return () => {
      done = true;
      cleanup();
    };
  }, [location.pathname, user]);

  return null;
};

export default LessonProgressTracker;
