"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";

/**
 * Scroll-synced tab navigation for the CMS detail panes.
 *
 * Sections are stacked vertically inside a scroll container. As the user scrolls,
 * `activeId` tracks the section nearest the top (accounting for the sticky header
 * `offset`). `scrollTo(id)` smooth-scrolls a section into view just below the
 * sticky header. A short click-lock prevents the scrollspy from fighting the
 * programmatic smooth-scroll.
 */
export function useScrollSpy(
  containerRef: RefObject<HTMLElement | null>,
  ids: string[],
  offset: number,
): { activeId: string; scrollTo: (id: string) => void } {
  const [activeId, setActiveId] = useState(ids[0] ?? "");
  const clickLockRef = useRef(false);
  const key = ids.join("|");

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    function compute() {
      if (clickLockRef.current || !container) return;
      const containerTop = container.getBoundingClientRect().top;
      let current = ids[0] ?? "";
      for (const id of ids) {
        const el = container.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
        if (!el) continue;
        const top = el.getBoundingClientRect().top - containerTop;
        if (top <= offset + 2) current = id;
      }
      setActiveId(prev => (prev === current ? prev : current));
    }

    container.addEventListener("scroll", compute, { passive: true });
    window.addEventListener("resize", compute);
    compute();
    return () => {
      container.removeEventListener("scroll", compute);
      window.removeEventListener("resize", compute);
    };
  }, [containerRef, key, offset, ids]);

  const scrollTo = useCallback((id: string) => {
    const container = containerRef.current;
    const el = container?.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
    if (!container || !el) return;
    clickLockRef.current = true;
    setActiveId(id);
    const top = el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - offset;
    container.scrollTo({ top, behavior: "smooth" });
    window.setTimeout(() => { clickLockRef.current = false; }, 650);
  }, [containerRef, offset]);

  return { activeId, scrollTo };
}
