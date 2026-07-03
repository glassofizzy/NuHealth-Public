"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/**
 * View switcher for the merged Insights tab. "Trends" was folded into the
 * "Insights" top-nav tab; this segmented control (in each page's header) lets
 * the user move between the AI insights view (/insights) and the trend charts
 * (/trends), which keep their own layouts.
 */
export default function InsightsViewNav() {
  const pathname = usePathname();
  const onTrends = pathname.startsWith("/trends");
  return (
    <div className="lib-seg" style={{ margin: 0, flexShrink: 0 }}>
      <Link href="/insights" className={`lib-seg-btn ${!onTrends ? "active" : ""}`}>Insights</Link>
      <Link href="/trends" className={`lib-seg-btn ${onTrends ? "active" : ""}`}>Trends</Link>
    </div>
  );
}
