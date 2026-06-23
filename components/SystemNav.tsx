import type { SystemNavItem } from "@/lib/insights";

export default function SystemNav({ items }: { items: SystemNavItem[] }) {
  if (items.length === 0) return null;
  return (
    <div className="sysnav">
      {items.map((s, i) => (
        <span key={i} className="sysnav-chip" title={s.oneLine}>
          <span className={`sysnav-dot tone-${s.tone}`} />
          <span style={{ fontWeight: 600 }}>{s.categoryName}</span>
          <span className="sysnav-line">{s.oneLine}</span>
        </span>
      ))}
    </div>
  );
}
