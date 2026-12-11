/**
 * Full-page play: the browser's full screen where it is allowed, otherwise (iPhone Safari,
 * embedded frames) the element is pinned over the whole page with CSS. Either way the
 * element gets the `fullpage` class while it is on, and Escape or the button turns it off.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

export function useFullPage(target: () => HTMLElement | null) {
  const [on, setOn] = useState(false);
  const el = useRef<HTMLElement | null>(null);
  const native = useRef(false);

  const off = useCallback(() => {
    el.current?.classList.remove('fullpage');
    document.documentElement.classList.remove('fullpage-lock');
    if (native.current && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    native.current = false;
    el.current = null;
    setOn(false);
  }, []);

  const enter = useCallback(async () => {
    const t = target();
    if (!t) return;
    el.current = t;
    t.classList.add('fullpage');
    document.documentElement.classList.add('fullpage-lock');
    setOn(true);
    if (t.requestFullscreen && document.fullscreenEnabled) {
      try {
        await t.requestFullscreen({ navigationUI: 'hide' });
        native.current = true;
      } catch {
        native.current = false;
      }
    }
    // The canvas sizes itself from its box on the next frame; nudge listeners that size on resize.
    window.dispatchEvent(new Event('resize'));
  }, [target]);

  const toggle = useCallback(() => (on ? off() : void enter()), [on, off, enter]);

  useEffect(() => {
    // Leaving the browser's full screen (Esc, the system gesture) ends full page too.
    const change = () => {
      if (native.current && !document.fullscreenElement) off();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && el.current && !native.current) off();
    };
    document.addEventListener('fullscreenchange', change);
    window.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('fullscreenchange', change);
      window.removeEventListener('keydown', key);
    };
  }, [off]);

  // Unmounting while full page: put the page back.
  useEffect(() => () => {
    if (el.current) off();
  }, [off]);

  return { on, toggle };
}
