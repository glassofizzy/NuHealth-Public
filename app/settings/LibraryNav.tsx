"use client";

import Link from "next/link";

/**
 * Two-level Library CMS navigation, rendered once by SettingsClient at full
 * content width ABOVE the CMS body (not inside the 320px sidecard — that was
 * what clipped the old 4-pill toggle).
 *
 * Top level: Biomarkers · Treatments. The Treatments pillar owns the treatment
 * categories that live in the product (`/treatments`): Medications (the drug
 * review queue), Vaccines, and Supplements — so those three sit under a sub-nav
 * instead of masquerading as top-level siblings. Routes are unchanged; the slug
 * decides which pill is active.
 */
type Section = "biomarkers" | "vaccines" | "treatments" | "nutrition";

export default function LibraryNav({ section }: { section: Section }) {
  const isTreatmentFamily = section !== "biomarkers";

  return (
    <div className="lib-nav">
      <div className="lib-nav-top">
        <Link
          href="/settings/library/biomarkers"
          className={section === "biomarkers" ? "active" : ""}
        >
          Biomarkers
        </Link>
        <Link
          href="/settings/library/treatments"
          className={isTreatmentFamily ? "active" : ""}
        >
          Treatments
        </Link>
      </div>

      {isTreatmentFamily && (
        <div className="lib-nav-sub">
          <Link
            href="/settings/library/treatments"
            className={section === "treatments" ? "active" : ""}
          >
            Medications
          </Link>
          <Link
            href="/settings/library/vaccines"
            className={section === "vaccines" ? "active" : ""}
          >
            Vaccines
          </Link>
          <Link
            href="/settings/library/nutrition"
            className={section === "nutrition" ? "active" : ""}
          >
            Supplements
          </Link>
        </div>
      )}
    </div>
  );
}
