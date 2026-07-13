"use client";
import type { TreatmentGroup } from "@/lib/treatmentTypes";

// ── Reusable labelled field ───────────────────────────────────────────────────
export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="vax-field"><span className="label">{label}</span>{children}</label>;
}

export function StackSelect({ value, stacks, onChange }: { value: string; stacks: TreatmentGroup[]; onChange: (v: string) => void }) {
  return (
    <select className="vax-input" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">— None —</option>
      {stacks.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
    </select>
  );
}
