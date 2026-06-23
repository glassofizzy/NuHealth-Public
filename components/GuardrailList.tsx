import type { Guardrail } from "@/lib/insights";

export default function GuardrailList({ guardrails }: { guardrails: Guardrail[] }) {
  if (guardrails.length === 0) return null;
  return (
    <div className="card" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <div className="insight-card-head" style={{ marginBottom: 8 }}>Don&apos;t overreact</div>
      {guardrails.map((g, i) => (
        <div key={i} className="guardrail-row">
          {g.biomarkerId && <span className="guardrail-marker">{g.biomarkerId.toUpperCase()}</span>}
          <span className="guardrail-note">{g.note}</span>
        </div>
      ))}
    </div>
  );
}
