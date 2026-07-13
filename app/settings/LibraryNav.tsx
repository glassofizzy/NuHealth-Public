"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

/**
 * Library CMS nav, rendered once by SettingsClient at full content width above
 * the CMS body. Two pills in a fixed-footprint segmented control:
 *   Biomarkers   |   Treatments · <Type> ▾
 *
 * The treatment *type* (Medications / Vaccines / Supplements) is a compact
 * dropdown on the Treatments pill rather than extra pills — so the toggle
 * footprint never grows as more treatment types are added. Routes/slugs are
 * unchanged; the active slug decides the pill state + the type label.
 */
type Section = "biomarkers" | "vaccines" | "treatments" | "nutrition" | "procedures";

const TREATMENT_TYPES: { slug: Section; label: string }[] = [
  { slug: "treatments", label: "Meds / Injections" },
  { slug: "nutrition", label: "Supplements" },
  { slug: "procedures", label: "Procedures / Therapy" },
  { slug: "vaccines", label: "Vaccines" },
];

export default function LibraryNav({ section }: { section: Section }) {
  const isTreatmentFamily = section !== "biomarkers";
  const activeType = TREATMENT_TYPES.find(t => t.slug === section);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="lib-nav">
      <div className="lib-nav-seg">
        <Link
          href="/settings/library/biomarkers"
          className={`lib-nav-pill ${section === "biomarkers" ? "active" : ""}`}
        >
          Biomarkers
        </Link>

        <div className="lib-nav-menu-wrap" ref={wrapRef}>
          <button
            type="button"
            className={`lib-nav-pill lib-nav-pill--menu ${isTreatmentFamily ? "active" : ""}`}
            onClick={() => setOpen(o => !o)}
            aria-haspopup="menu"
            aria-expanded={open}
          >
            <span>Treatments{activeType ? ` · ${activeType.label}` : ""}</span>
            <span className="lib-nav-caret" aria-hidden>▾</span>
          </button>

          {open && (
            <div className="lib-nav-menu" role="menu">
              {TREATMENT_TYPES.map(t => (
                <Link
                  key={t.slug}
                  href={`/settings/library/${t.slug}`}
                  role="menuitem"
                  className={section === t.slug ? "active" : ""}
                  onClick={() => setOpen(false)}
                >
                  {t.label}
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
