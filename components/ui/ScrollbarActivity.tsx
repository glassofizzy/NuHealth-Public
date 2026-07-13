"use client";

import { useEffect } from "react";

/**
 * Marks whichever element is actively scrolling with [data-scrolling] so the
 * global scrollbar CSS (globals.css) can fade its thumb in, then clears the
 * flag 900ms after the last scroll event. Listens in capture phase on window,
 * so it covers every scrollable element in the app — both axes.
 */
export default function ScrollbarActivity() {
  useEffect(() => {
    const timers = new Map<Element, number>();
    const onScroll = (e: Event) => {
      const el = e.target instanceof Element ? e.target : document.documentElement;
      el.setAttribute("data-scrolling", "");
      const prev = timers.get(el);
      if (prev !== undefined) window.clearTimeout(prev);
      timers.set(
        el,
        window.setTimeout(() => {
          el.removeAttribute("data-scrolling");
          timers.delete(el);
        }, 900)
      );
    };
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll, { capture: true });
      timers.forEach((t) => window.clearTimeout(t));
      timers.forEach((_, el) => el.removeAttribute("data-scrolling"));
    };
  }, []);
  return null;
}
