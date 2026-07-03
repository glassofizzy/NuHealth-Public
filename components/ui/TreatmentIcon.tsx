// Renders the design-handoff treatment icons (public/icons/treatment/*.svg),
// tinted to the current text color via CSS mask so they inherit color like text.
const FILE: Record<string, string> = {
  medication: "medication", injection: "injection", supplement: "supplement",
  vaccine: "immunization", procedure: "procedure", physio: "physio",
};

export function TreatmentIcon({ type, size = 17 }: { type: string; size?: number }) {
  const url = `url(/icons/treatment/${FILE[type] ?? "medication"}.svg)`;
  // Supplement (vitamin-C wedge) is thin fill-based line-art; a darker tint lets it carry weight.
  const cls = type === "supplement" ? "ui-mask-icon ui-mask-icon--supplement" : "ui-mask-icon";
  return <span className={cls} aria-hidden="true" style={{ width: size, height: size, WebkitMaskImage: url, maskImage: url }} />;
}
