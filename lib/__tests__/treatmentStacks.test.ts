/** S2 — stacks (treatment_groups): CRUD, membership, bulk-end, delete-ungroups. */
import { describe, it, expect, afterEach } from "vitest";
import { getDb } from "../db";
import {
  createStack, getStacks, updateStack, deleteStack, endStack,
  createTreatment, getTreatment, updateTreatmentRecord,
} from "../treatmentDb";

function db() { return getDb(); }

function wipe() {
  db().prepare("DELETE FROM treatment_records WHERE label LIKE 'TEST\\_%' ESCAPE '\\'").run();
  db().prepare("DELETE FROM treatment_catalog  WHERE name  LIKE 'TEST\\_%' ESCAPE '\\'").run();
  db().prepare("DELETE FROM treatment_groups   WHERE label LIKE 'TEST\\_%' ESCAPE '\\'").run();
}

describe("treatmentDb — stacks", () => {
  afterEach(wipe);

  it("T-STK-01: createStack + getStacks (defaults type=stack, status=active)", () => {
    const id = createStack({ label: "TEST_Prenatal", notes: "for pregnancy" });
    const s = getStacks().find(x => x.id === id);
    expect(s).toBeTruthy();
    expect(s!.label).toBe("TEST_Prenatal");
    expect(s!.type).toBe("stack");
    expect(s!.status).toBe("active");
  });

  it("T-STK-02: assign a treatment to a stack at create time", () => {
    const sid = createStack({ label: "TEST_Prenatal" });
    const tid = createTreatment({ type: "supplement", name: "TEST_Folate", group_id: sid });
    expect(getTreatment(tid)!.group_id).toBe(sid);
  });

  it("T-STK-03: reassign / remove a treatment from a stack via update", () => {
    const sid = createStack({ label: "TEST_Prenatal" });
    const tid = createTreatment({ type: "supplement", name: "TEST_CoQ10" });
    updateTreatmentRecord(tid, { group_id: sid });
    expect(getTreatment(tid)!.group_id).toBe(sid);
    updateTreatmentRecord(tid, { group_id: null });
    expect(getTreatment(tid)!.group_id).toBeNull();
  });

  it("T-STK-04: endStack completes current members + the stack, leaves terminal members alone", () => {
    const sid = createStack({ label: "TEST_Prenatal" });
    const active = createTreatment({ type: "supplement", name: "TEST_Folate", group_id: sid, status: "active" });
    const already = createTreatment({ type: "supplement", name: "TEST_OldVit", group_id: sid, status: "cancelled" });
    const ended = endStack(sid, "2026-06-27");
    expect(ended).toBe(1);
    expect(getTreatment(active)!.status).toBe("completed");
    expect(getTreatment(active)!.end_date).toBe("2026-06-27");
    expect(getTreatment(already)!.status).toBe("cancelled");
    expect(getStacks().find(s => s.id === sid)!.status).toBe("completed");
  });

  it("T-STK-05: deleteStack ungroups members (they survive) and removes the stack", () => {
    const sid = createStack({ label: "TEST_Prenatal" });
    const tid = createTreatment({ type: "supplement", name: "TEST_Folate", group_id: sid });
    deleteStack(sid);
    expect(getStacks().find(s => s.id === sid)).toBeUndefined();
    const t = getTreatment(tid);
    expect(t).toBeTruthy();
    expect(t!.group_id).toBeNull();
  });

  it("T-STK-06: updateStack patches label + notes", () => {
    const sid = createStack({ label: "TEST_Prenatal" });
    updateStack(sid, { label: "TEST_Prenatal Plus", notes: "updated" });
    const s = getStacks().find(x => x.id === sid)!;
    expect(s.label).toBe("TEST_Prenatal Plus");
    expect(s.notes).toBe("updated");
  });
});
