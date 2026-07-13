"use client";

// Numbered collapsible tonal card — the drawer-body building block from the
// tonal handoff (.v3-card). Controlled, so the drawer can auto-open a card
// (e.g. Dosage on a caution/warning insight).
export function TonalCard({ num, title, tag, headExtra, className, open, onToggle, children }: {
  num: string;
  title: string;
  tag?: React.ReactNode;
  /** Right-side extra before the chevron (e.g. a count pill while collapsed). */
  headExtra?: React.ReactNode;
  className?: string;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className={`v3-card${className ? ` ${className}` : ""}`}>
      <button className="v3-head" onClick={onToggle} aria-expanded={open}>
        <span className="v3-head-l">
          <span className="v3-num">{num}</span>
          <span className="vsec-title">{title} {tag}</span>
        </span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
          {headExtra}
          <span className="v3-chev">{open ? "−" : "+"}</span>
        </span>
      </button>
      {open && <div className="v3-body">{children}</div>}
    </div>
  );
}

function IconSparkle() {
  return (
    <svg className="txn-tagicon" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 4l1.6 4.4L18 10l-4.4 1.6L12 16l-1.6-4.4L6 10l4.4-1.6z" />
      <path d="M18.6 4.4l.5 1.6 1.6.5-1.6.5-.5 1.6-.5-1.6-1.6-.5 1.6-.5z" />
    </svg>
  );
}
function IconFinger() {
  return (
    <svg className="txn-tagicon" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 11.3a7 7 0 0 1 13.2-3.1" />
      <path d="M5.6 19.5A9 9 0 0 1 4.6 14" />
      <path d="M9 12a3 3 0 0 1 6 0c0 3.2-.4 5.9-1.3 8.4" />
      <path d="M12 12.4c0 3.5-.4 6.3-1.4 8.9" />
      <path d="M18.7 12.1c.2 2.4-.1 4.8-.9 7" />
    </svg>
  );
}

export function AiTag() { return <span className="txn-tag ai"><IconSparkle />AI Enrichment</span>; }
export function PersonalTag() { return <span className="txn-tag personal"><IconFinger />Based on you</span>; }
