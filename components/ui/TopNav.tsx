"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/",            label: "Dashboard"  },
  { href: "/biomarkers",  label: "Biomarkers" },
  // "Trends" folded into "Insights" — the trend charts now live under the
  // Insights tab (view switcher in the page header). /trends still resolves.
  { href: "/insights",    label: "Insights"   },
  { href: "/health-chapters", label: "Health Chapters" },
  // Vaccines live inline in the Treatments list (Immunizations category), so no
  // standalone tab. /vaccinations still resolves (redirects into Treatments).
  { href: "/treatments",   label: "Treatments" },
  // "Documents" folded into Settings → Documents. The nav-right "Upload" pill
  // and /upload (now a redirect to /settings/documents) remain quick entry points.
  { href: "/settings",         label: "Settings" },
];

export default function TopNav() {
  const pathname = usePathname();
  const active = (href: string) => {
    if (href === "/") return pathname === "/";
    // Insights tab stays highlighted on the folded-in Trends view too.
    if (href === "/insights") return pathname.startsWith("/insights") || pathname.startsWith("/trends");
    return pathname.startsWith(href);
  };

  return (
    <nav className="topnav">
      <Link href="/" className="brand">
        {/* plain <img>: next/image sends SVG srcs through the optimizer, which rejects them */}
        <img src="/nuhealth-heart-fingerprint.svg" alt="NüHealth" width={36} height={36} style={{ objectFit: "contain" }} />
        <span>NüHealth</span>
      </Link>
      <div className="nav-tabs">
        {TABS.map(t => (
          <Link key={t.href} href={t.href} className={`nav-tab ${active(t.href) ? "active" : ""}`}>
            {t.label}
          </Link>
        ))}
      </div>
      <div className="nav-right">
        <Link href="/upload" className="pill-btn ghost">Upload</Link>
      </div>
    </nav>
  );
}
