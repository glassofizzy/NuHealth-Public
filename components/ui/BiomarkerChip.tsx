import type { BiomarkerChip } from "@/lib/entityLinkTypes";

function shortName(n: string): string {
  return n.length > 18 ? n.slice(0, 17) + "…" : n;
}
function fmt(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

/** "Folate 25 ↑ 42" — baseline → current, arrow colored by status trend. */
export function BiomarkerChipView({ chip }: { chip: BiomarkerChip }) {
  const title = `${chip.name}${chip.unit ? ` (${chip.unit})` : ""}`;
  if (chip.current == null) {
    return <span className="tx-chip placeholder" title={title}>{shortName(chip.name)} —</span>;
  }
  const arrow = chip.direction === "up" ? "↑" : chip.direction === "down" ? "↓" : "→";
  const cls = chip.trend === "improved" ? "good" : chip.trend === "worse" ? "bad" : "";
  return (
    <span className="tx-chip" title={title}>
      {shortName(chip.name)} {chip.baseline != null ? `${fmt(chip.baseline)} ` : ""}
      <span className={cls}>{arrow} {fmt(chip.current)}</span>
    </span>
  );
}
