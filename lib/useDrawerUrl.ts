"use client";
import { useCallback, useEffect, useState } from "react";

/**
 * Deep-linkable drawer state synced to `${basePath}/<id>` via the History API
 * (shallow — no Next navigation, so the underlying list never refetches).
 * Back/forward and direct entry (an `[id]` route passing `initialId`) both work.
 */
export function useDrawerUrl(basePath: string, initialId: string | null = null) {
  const [detailId, setDetailId] = useState<string | null>(initialId);

  const open = useCallback((id: string) => {
    setDetailId(id);
    window.history.pushState(null, "", `${basePath}/${encodeURIComponent(id)}`);
  }, [basePath]);

  const close = useCallback(() => {
    setDetailId(null);
    window.history.pushState(null, "", basePath);
  }, [basePath]);

  // Keep state in sync when the user navigates back/forward.
  useEffect(() => {
    const onPop = () => {
      const m = window.location.pathname.match(new RegExp(`^${basePath}/(.+)$`));
      setDetailId(m ? decodeURIComponent(m[1]) : null);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [basePath]);

  return { detailId, open, close, setDetailId };
}
