"use client";
import { LinkEditor } from "@/components/ui/LinkEditor";
import { OutcomesSection } from "@/components/ui/OutcomesSection";
import type { TreatmentView } from "@/lib/treatmentTypes";
import type { UseCaseView } from "./useDrawerData";

type Opt = { id: string; label: string };

const STRENGTHS = new Set(["strong", "moderate", "weak", "emerging"]);

// Card 02 — "What it's for": use chips (supplement enrichment) or the
// indication line, plus the linked biomarkers & conditions block + outcomes.
export function WhatItsForCard({ t, useCases, indication, bioOpts, chapOpts, onChanged }: {
  t: TreatmentView;
  useCases: UseCaseView[];
  indication: string;
  bioOpts: Opt[]; chapOpts: Opt[];
  onChanged: () => void;
}) {
  // Dedupe enrichment chips against manually linked conditions (case-insensitive).
  const linkedLabels = new Set(
    (t.links ?? [])
      .filter(l => l.other_type === "health_chapter")
      .map(l => l.other_label.trim().toLowerCase())
  );
  const chips = useCases.filter(u => u.label && !linkedLabels.has(u.label.trim().toLowerCase()));
  const isSupplement = t.type === "supplement";

  return (
    <div className="txn">
      {isSupplement && chips.length > 0 && (
        <div className="txn-uses">
          {chips.map((u, i) => {
            const s = STRENGTHS.has(u.evidence) ? u.evidence : "weak";
            return (
              <span key={i} className={`txn-use s-${s}`}>
                <span className="txn-use-dot" />{u.label}
                <span className={`txn-strength s-${s}`}>{u.evidence}</span>
              </span>
            );
          })}
        </div>
      )}
      {!isSupplement && indication && (
        <div>
          <div className="txd-acc-lbl">Indicated for</div>
          <p className="txn-insight-body" style={{ margin: 0 }}>{indication}</p>
        </div>
      )}
      <div className="txd-links" style={{ marginTop: -22 /* offset LinkEditor's own top margin */ }}>
        <LinkEditor entityType="treatment_record" entityId={t.id} links={t.links ?? []} onChanged={onChanged}
          groups={[
            { key: "bio", label: "Monitored biomarkers", addLabel: "+ Link biomarker", otherType: "biomarker", relation: "monitors", entityIsSource: true, options: bioOpts },
            { key: "chap", label: "Treats / targets", addLabel: "+ Link condition", otherType: "health_chapter", relation: "treats", entityIsSource: true, options: chapOpts },
          ]} />
        {(t.outcomes?.length ?? 0) > 0 && (
          <div className="txd-outcomes">
            <OutcomesSection
              outcomes={t.outcomes ?? []}
              recorded={t.recordedOutcomes ?? []}
              markers={t.start_date ? [{ label: t.label, type: t.type, dose: t.dose, date: t.start_date }] : []}
            />
          </div>
        )}
      </div>
    </div>
  );
}
