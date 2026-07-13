"use client";
import { CatalogProfile } from "@/components/ui/InteractionFlags";
import { ObservationLogEditor } from "@/components/ui/ObservationLog";
import type { TreatmentView } from "@/lib/treatmentTypes";
import type { RelationView } from "./useDrawerData";

// Card 05 (03 for non-supplements) — "Side effects (& interactions)":
// the catalog's reference profile, the enrichment works-with / competes-with
// columns (supplements), and the append-only symptom / side-effect log.
export function SideEffectsCard({ t, synergies, antagonists, onChanged }: {
  t: TreatmentView;
  synergies: RelationView[];
  antagonists: RelationView[];
  onChanged: () => void;
}) {
  const hasIntx = synergies.length > 0 || antagonists.length > 0;
  return (
    <div className="txn">
      <CatalogProfile profile={t.catalogProfile} />
      {hasIntx && (
        <div className="txn-intx">
          <div>
            <div className="txn-lbl good">Works well with</div>
            <div className="txn-intx-list">
              {synergies.map((x, i) => (
                <div key={i} className="txn-intx-row good">
                  <span className="txn-intx-name">{x.compound}</span>
                  {x.benefit && <span className="txn-intx-note">{x.benefit}</span>}
                </div>
              ))}
            </div>
          </div>
          <div>
            <div className="txn-lbl warn">Competes with</div>
            <div className="txn-intx-list">
              {antagonists.map((x, i) => (
                <div key={i} className="txn-intx-row warn">
                  <span className="txn-intx-name">{x.compound}</span>
                  {x.effect && <span className="txn-intx-note">{x.effect}</span>}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
      <div style={{ marginTop: -22 /* offset the editor's own top margin */ }}>
        <ObservationLogEditor subjectType="treatment_record" subjectId={t.id} logs={t.logs ?? []}
          label="Symptoms & side effects" addLabel="+ Log symptom / side effect" defaultKind="side_effect" onChanged={onChanged} />
      </div>
    </div>
  );
}
