"use client";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/",            label: "Dashboard"  },
  { href: "/biomarkers",  label: "Biomarkers" },
  { href: "/trends",      label: "Trends"     },
  { href: "/insights",    label: "Insights"   },
  { href: "/ivf",         label: "Fertility"   },
  { href: "/upload",      label: "Documents"  },
  { href: "/settings",         label: "Settings" },
];

export default function TopNav() {
  const pathname = usePathname();
  const active = (href: string) => href === "/" ? pathname === "/" : pathname.startsWith(href);

  return (
    <nav className="topnav">
      <Link href="/" className="brand">
        <Image src="/xx-logo.png" alt="NüHealth" width={36} height={36} style={{ objectFit: "contain" }} priority />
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
