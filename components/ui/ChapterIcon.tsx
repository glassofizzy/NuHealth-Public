// Renders the design-handoff health-domain icons (public/icons/health/*.svg),
// tinted to the current text color via CSS mask so they inherit color like text.
const FILE: Record<string, string> = {
  condition: "condition", infection: "infection", msk: "msk", allergy: "allergy", goal: "goal", reproductive: "reproductive",
};

export function ChapterIcon({ domain, size = 17 }: { domain: string; size?: number }) {
  const url = `url(/icons/health/${FILE[domain] ?? "condition"}.svg)`;
  return <span className="ui-mask-icon" aria-hidden="true" style={{ width: size, height: size, WebkitMaskImage: url, maskImage: url }} />;
}
