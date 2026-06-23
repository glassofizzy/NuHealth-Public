"use client";

import { useState, useEffect, useCallback } from "react";
import type {
  IvfExpenseItem,
  IvfCoverageEntry,
  ExpenseCategory,
  CoverageType,
} from "@/lib/db";
import FinancialsImportModal from "./FinancialsImportModal";

interface StimMedSummary {
  name: string;
  totalDose: number;
  unit: string;
}

interface Props {
  cycleId: string;
  stimMedications?: StimMedSummary[];
}

type NewExpense = {
  category: ExpenseCategory;
  name: string;
  quantity: string;
  unit: string;
  cost_per_unit: string;
  total_amount: string;
  currency: string;
};

type NewCoverage = {
  coverage_type: CoverageType;
  provider_name: string;
  amount: string;
  currency: string;
};

const EMPTY_EXPENSE: NewExpense = {
  category: "medication",
  name: "",
  quantity: "",
  unit: "",
  cost_per_unit: "",
  total_amount: "",
  currency: "SGD",
};

const EMPTY_COVERAGE: NewCoverage = {
  coverage_type: "medisave",
  provider_name: "",
  amount: "",
  currency: "SGD",
};

const EXPENSE_CATEGORY_LABELS: Record<ExpenseCategory, string> = {
  medication: "Medication",
  monitoring: "Monitoring visit",
  retrieval: "Egg retrieval",
  embryology: "Embryology lab",
  pgt_a: "PGT-A testing",
  storage: "Embryo storage",
  other: "Other",
};

const COVERAGE_TYPE_LABELS: Record<CoverageType, string> = {
  medisave: "Medisave",
  insurance: "Insurance",
  grant: "Government grant",
  other: "Other",
};

function fmt(amount: number, currency: string): string {
  const sym = currency === "SGD" ? "S$" : currency === "GBP" ? "£" : currency === "EUR" ? "€" : "$";
  return `${sym}${amount.toLocaleString("en-SG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// ── Inline expense row editor ─────────────────────────────────────────────────

function ExpenseForm({
  initial,
  stimMedications,
  onSave,
  onCancel,
}: {
  initial: NewExpense;
  stimMedications: StimMedSummary[];
  onSave: (d: NewExpense) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState(initial);
  const [autoFilledFromStim, setAutoFilledFromStim] = useState(false);
  const isMed = form.category === "medication";

  const set = (k: keyof NewExpense, v: string) => setForm(p => ({ ...p, [k]: v }));

  const handleNameChange = (v: string) => {
    const matched = stimMedications.find(m => m.name === v);
    if (matched && !form.quantity && !form.unit) {
      setForm(p => ({
        ...p,
        name: v,
        quantity: matched.totalDose > 0 ? String(matched.totalDose) : p.quantity,
        unit: matched.unit || p.unit,
      }));
      setAutoFilledFromStim(true);
    } else {
      set("name", v);
      if (!matched) setAutoFilledFromStim(false);
    }
  };

  const handleQtyOrUnit = (k: "quantity" | "cost_per_unit", v: string) => {
    const updated = { ...form, [k]: v };
    const q = parseFloat(updated.quantity);
    const cpu = parseFloat(updated.cost_per_unit);
    if (!isNaN(q) && !isNaN(cpu)) updated.total_amount = (q * cpu).toFixed(2);
    setForm(updated);
  };

  const handleUnitChange = (v: string) => {
    set("unit", v);
    setAutoFilledFromStim(false);
  };

  const valid = form.name.trim() && parseFloat(form.total_amount) > 0;

  return (
    <tr>
      <td colSpan={5} style={{ padding: "8px 0" }}>
        <div style={{
          background: "var(--surface-2)",
          borderRadius: "var(--rad-sm)",
          padding: "12px 14px",
          display: "flex",
          flexDirection: "column",
          gap: "8px",
        }}>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <select
              value={form.category}
              onChange={e => set("category", e.target.value)}
              style={inputStyle}
            >
              {(Object.keys(EXPENSE_CATEGORY_LABELS) as ExpenseCategory[]).map(k => (
                <option key={k} value={k}>{EXPENSE_CATEGORY_LABELS[k]}</option>
              ))}
            </select>

            <input
              list="med-names-list"
              placeholder={isMed ? "Medication name" : "Description"}
              value={form.name}
              onChange={e => handleNameChange(e.target.value)}
              style={{ ...inputStyle, flex: 2, minWidth: "140px" }}
            />
            {isMed && stimMedications.length > 0 && (
              <datalist id="med-names-list">
                {stimMedications.map(m => <option key={m.name} value={m.name} />)}
              </datalist>
            )}
          </div>

          {isMed && (
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
              <input
                type="number"
                placeholder="Qty"
                min="0"
                value={form.quantity}
                onChange={e => handleQtyOrUnit("quantity", e.target.value)}
                style={{ ...inputStyle, width: "80px" }}
              />
              <input
                list="unit-options-list"
                placeholder="Unit"
                value={form.unit}
                onChange={e => handleUnitChange(e.target.value)}
                style={{ ...inputStyle, width: "100px" }}
              />
              <datalist id="unit-options-list">
                <option value="IU" />
                <option value="mcg" />
                <option value="mg" />
                <option value="units" />
                <option value="vials" />
                <option value="pens" />
                <option value="ampoules" />
              </datalist>
              <input
                type="number"
                placeholder="$/unit"
                min="0"
                step="0.01"
                value={form.cost_per_unit}
                onChange={e => handleQtyOrUnit("cost_per_unit", e.target.value)}
                style={{ ...inputStyle, width: "100px" }}
              />
              {autoFilledFromStim && (
                <span style={{ fontSize: "11px", color: "var(--ink-3)", fontStyle: "italic" }}>
                  Based on stim chart
                </span>
              )}
            </div>
          )}

          <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
            <input
              type="number"
              placeholder="Total amount"
              min="0"
              step="0.01"
              value={form.total_amount}
              onChange={e => set("total_amount", e.target.value)}
              style={{ ...inputStyle, width: "130px" }}
            />
            <select value={form.currency} onChange={e => set("currency", e.target.value)} style={inputStyle}>
              <option value="SGD">SGD</option>
              <option value="USD">USD</option>
              <option value="GBP">GBP</option>
              <option value="EUR">EUR</option>
              <option value="AUD">AUD</option>
              <option value="MYR">MYR</option>
            </select>
            <button
              disabled={!valid}
              onClick={() => valid && onSave(form)}
              style={{
                ...btnStyle,
                background: valid ? "var(--ink)" : "var(--hair)",
                color: valid ? "var(--bg)" : "var(--ink-4)",
                cursor: valid ? "pointer" : "default",
              }}
            >Save</button>
            <button onClick={onCancel} style={{ ...btnStyle, background: "none", border: "1px solid var(--hair)" }}>
              Cancel
            </button>
          </div>
        </div>
      </td>
    </tr>
  );
}

// ── Inline coverage row editor ────────────────────────────────────────────────

function CoverageForm({
  initial,
  onSave,
  onCancel,
}: {
  initial: NewCoverage;
  onSave: (d: NewCoverage) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState(initial);
  const set = (k: keyof NewCoverage, v: string) => setForm(p => ({ ...p, [k]: v }));
  const valid = parseFloat(form.amount) > 0;

  return (
    <tr>
      <td colSpan={4} style={{ padding: "8px 0" }}>
        <div style={{
          background: "var(--surface-2)",
          borderRadius: "var(--rad-sm)",
          padding: "12px 14px",
          display: "flex",
          gap: "8px",
          flexWrap: "wrap",
          alignItems: "center",
        }}>
          <select value={form.coverage_type} onChange={e => set("coverage_type", e.target.value)} style={inputStyle}>
            {(Object.keys(COVERAGE_TYPE_LABELS) as CoverageType[]).map(k => (
              <option key={k} value={k}>{COVERAGE_TYPE_LABELS[k]}</option>
            ))}
          </select>
          <input
            placeholder="Provider (optional)"
            value={form.provider_name}
            onChange={e => set("provider_name", e.target.value)}
            style={{ ...inputStyle, flex: 2, minWidth: "120px" }}
          />
          <input
            type="number"
            placeholder="Amount"
            min="0"
            step="0.01"
            value={form.amount}
            onChange={e => set("amount", e.target.value)}
            style={{ ...inputStyle, width: "120px" }}
          />
          <select value={form.currency} onChange={e => set("currency", e.target.value)} style={inputStyle}>
            <option value="SGD">SGD</option>
            <option value="USD">USD</option>
            <option value="GBP">GBP</option>
            <option value="EUR">EUR</option>
            <option value="AUD">AUD</option>
            <option value="MYR">MYR</option>
          </select>
          <button
            disabled={!valid}
            onClick={() => valid && onSave(form)}
            style={{
              ...btnStyle,
              background: valid ? "var(--ink)" : "var(--hair)",
              color: valid ? "var(--bg)" : "var(--ink-4)",
              cursor: valid ? "pointer" : "default",
            }}
          >Save</button>
          <button onClick={onCancel} style={{ ...btnStyle, background: "none", border: "1px solid var(--hair)" }}>
            Cancel
          </button>
        </div>
      </td>
    </tr>
  );
}

// ── Shared styles ─────────────────────────────────────────────────────────────

const inputStyle: React.CSSProperties = {
  padding: "6px 8px",
  borderRadius: "6px",
  border: "1px solid var(--hair)",
  fontSize: "13px",
  background: "var(--surface)",
  color: "var(--ink)",
  outline: "none",
};

const btnStyle: React.CSSProperties = {
  padding: "6px 12px",
  borderRadius: "6px",
  border: "none",
  fontSize: "12px",
  fontWeight: "500",
  cursor: "pointer",
};

const subheadStyle: React.CSSProperties = {
  fontSize: "11px",
  fontWeight: "600",
  letterSpacing: "0.08em",
  textTransform: "uppercase",
  color: "var(--ink-3)",
  marginBottom: "8px",
};

const tableStyle: React.CSSProperties = {
  width: "100%",
  borderCollapse: "collapse",
  fontSize: "13px",
};

const thStyle: React.CSSProperties = {
  textAlign: "left",
  padding: "6px 8px",
  fontWeight: "500",
  color: "var(--ink-3)",
  borderBottom: "1px solid var(--hair)",
  fontSize: "12px",
};

const tdStyle: React.CSSProperties = {
  padding: "8px 8px",
  borderBottom: "1px solid var(--hair)",
  verticalAlign: "middle",
};

// ── Main component ────────────────────────────────────────────────────────────

export default function CycleFinancials({ cycleId, stimMedications = [] }: Props) {
  const [expenses, setExpenses] = useState<IvfExpenseItem[]>([]);
  const [coverage, setCoverage] = useState<IvfCoverageEntry[]>([]);
  const [loading, setLoading] = useState(true);

  const [showAddExpense, setShowAddExpense] = useState(false);
  const [addExpenseCategory, setAddExpenseCategory] = useState<ExpenseCategory>("medication");
  const [editingExpenseId, setEditingExpenseId] = useState<string | null>(null);

  const [showAddCoverage, setShowAddCoverage] = useState(false);
  const [editingCovId, setEditingCovId] = useState<string | null>(null);
  const [includeGst, setIncludeGst] = useState(true);

  const [showImport, setShowImport] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [eRes, cRes] = await Promise.all([
        fetch(`/api/ivf/cycles/${cycleId}/expenses`),
        fetch(`/api/ivf/cycles/${cycleId}/coverage`),
      ]);
      if (eRes.ok) setExpenses((await eRes.json()).expenses ?? []);
      if (cRes.ok) setCoverage((await cRes.json()).coverage ?? []);
    } finally {
      setLoading(false);
    }
  }, [cycleId]);

  useEffect(() => { loadData(); }, [loadData]);

  // ── Expense CRUD ──────────────────────────────────────────────────────────

  const addExpense = async (form: NewExpense) => {
    const body = {
      category: form.category,
      name: form.name.trim(),
      quantity: form.quantity ? parseFloat(form.quantity) : null,
      unit: form.unit || null,
      cost_per_unit: form.cost_per_unit ? parseFloat(form.cost_per_unit) : null,
      total_amount: parseFloat(form.total_amount),
      currency: form.currency,
    };
    const res = await fetch(`/api/ivf/cycles/${cycleId}/expenses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      const { item } = await res.json();
      setExpenses(prev => [...prev, item]);
    }
    setShowAddExpense(false);
  };

  const updateExpense = async (id: string, form: NewExpense) => {
    const body = {
      category: form.category,
      name: form.name.trim(),
      quantity: form.quantity ? parseFloat(form.quantity) : null,
      unit: form.unit || null,
      cost_per_unit: form.cost_per_unit ? parseFloat(form.cost_per_unit) : null,
      total_amount: parseFloat(form.total_amount),
      currency: form.currency,
    };
    const res = await fetch(`/api/ivf/cycles/${cycleId}/expenses/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      const { item } = await res.json();
      setExpenses(prev => prev.map(e => e.id === id ? item : e));
    }
    setEditingExpenseId(null);
  };

  const deleteExpense = async (id: string) => {
    const res = await fetch(`/api/ivf/cycles/${cycleId}/expenses/${id}`, { method: "DELETE" });
    if (res.ok) setExpenses(prev => prev.filter(e => e.id !== id));
  };

  // ── Coverage CRUD ─────────────────────────────────────────────────────────

  const addCoverage = async (form: NewCoverage) => {
    const body = {
      coverage_type: form.coverage_type,
      provider_name: form.provider_name.trim() || null,
      amount: parseFloat(form.amount),
      currency: form.currency,
    };
    const res = await fetch(`/api/ivf/cycles/${cycleId}/coverage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      const { entry } = await res.json();
      setCoverage(prev => [...prev, entry]);
    }
    setShowAddCoverage(false);
  };

  const updateCoverage = async (id: string, form: NewCoverage) => {
    const body = {
      coverage_type: form.coverage_type,
      provider_name: form.provider_name.trim() || null,
      amount: parseFloat(form.amount),
      currency: form.currency,
    };
    const res = await fetch(`/api/ivf/cycles/${cycleId}/coverage/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      const { entry } = await res.json();
      setCoverage(prev => prev.map(c => c.id === id ? entry : c));
    }
    setEditingCovId(null);
  };

  const deleteCoverage = async (id: string) => {
    const res = await fetch(`/api/ivf/cycles/${cycleId}/coverage/${id}`, { method: "DELETE" });
    if (res.ok) setCoverage(prev => prev.filter(c => c.id !== id));
  };

  // ── Import handler ────────────────────────────────────────────────────────

  const handleImported = async (
    newExpenses: Omit<IvfExpenseItem, "id" | "cycle_id" | "created_at">[],
    newCoverage: Omit<IvfCoverageEntry, "id" | "cycle_id" | "created_at">[],
  ) => {
    await Promise.all([
      ...newExpenses.map(e => {
        if (e.category === "medication") {
          const existing = expenses.find(
            x =>
              x.category === "medication" &&
              x.name.trim().toLowerCase() === e.name.trim().toLowerCase(),
          );
          if (existing) {
            const newQty =
              existing.quantity != null && e.quantity != null
                ? existing.quantity + e.quantity
                : (e.quantity ?? existing.quantity);
            const newTotal = existing.total_amount + e.total_amount;
            return fetch(`/api/ivf/cycles/${cycleId}/expenses/${existing.id}`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                quantity: newQty,
                total_amount: newTotal,
                cost_per_unit:
                  newQty != null && newQty > 0
                    ? newTotal / newQty
                    : existing.cost_per_unit,
              }),
            });
          }
        }
        return fetch(`/api/ivf/cycles/${cycleId}/expenses`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(e),
        });
      }),
      ...newCoverage.map(c =>
        fetch(`/api/ivf/cycles/${cycleId}/coverage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(c),
        })
      ),
    ]);
    await loadData();
    setShowImport(false);
  };

  // ── Derived totals ────────────────────────────────────────────────────────

  const medExpenses = expenses.filter(e => e.category === "medication");
  const otherExpenses = expenses.filter(e => e.category !== "medication");
  const totalExpenses = expenses.reduce((s, e) => s + e.total_amount, 0);
  const totalCoverage = coverage.reduce((s, c) => s + c.amount, 0);
  const gstAmount = includeGst ? totalExpenses * 0.09 : 0;
  const totalWithGst = totalExpenses + gstAmount;
  const outOfPocket = Math.max(0, totalWithGst - totalCoverage);
  const primaryCurrency = expenses[0]?.currency ?? coverage[0]?.currency ?? "SGD";

  if (loading) return null;

  return (
    <div className="card" style={{ marginTop: "24px" }}>

      {/* ── Section header ──────────────────────────────────────────────────── */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "20px" }}>
        <h3 style={{ fontSize: "15px", fontWeight: "600", margin: 0 }}>Cycle Costs</h3>
        <button
          onClick={() => setShowImport(true)}
          style={{
            fontSize: "12px",
            color: "var(--ink-3)",
            background: "var(--surface-2)",
            border: "1px dashed var(--hair)",
            borderRadius: "999px",
            padding: "5px 12px",
            cursor: "pointer",
          }}
        >
          Import from receipt
        </button>
      </div>

      {/* ── 1. Medication costs ──────────────────────────────────────────────── */}
      <div style={{ marginBottom: "24px" }}>
        <p style={subheadStyle}>Medication Costs</p>
        <table style={tableStyle}>
          <thead>
            <tr>
              <th style={thStyle}>Medication</th>
              <th style={{ ...thStyle, textAlign: "right" }}>Qty</th>
              <th style={thStyle}>Unit</th>
              <th style={{ ...thStyle, textAlign: "right" }}>Per unit</th>
              <th style={{ ...thStyle, textAlign: "right" }}>Total</th>
              <th style={{ ...thStyle, width: "60px" }}></th>
            </tr>
          </thead>
          <tbody>
            {medExpenses.map(e => (
              editingExpenseId === e.id ? (
                <ExpenseForm
                  key={e.id}
                  initial={{
                    category: e.category,
                    name: e.name,
                    quantity: e.quantity != null ? String(e.quantity) : "",
                    unit: e.unit ?? "",
                    cost_per_unit: e.cost_per_unit != null ? String(e.cost_per_unit) : "",
                    total_amount: String(e.total_amount),
                    currency: e.currency,
                  }}
                  stimMedications={stimMedications}
                  onSave={form => updateExpense(e.id, form)}
                  onCancel={() => setEditingExpenseId(null)}
                />
              ) : (
                <tr key={e.id}>
                  <td style={tdStyle}>{e.name}</td>
                  <td style={{ ...tdStyle, textAlign: "right", color: "var(--ink-2)" }}>
                    {e.quantity != null ? e.quantity : "—"}
                  </td>
                  <td style={{ ...tdStyle, color: "var(--ink-2)" }}>{e.unit ?? "—"}</td>
                  <td style={{ ...tdStyle, textAlign: "right", color: "var(--ink-2)" }}>
                    {e.cost_per_unit != null ? fmt(e.cost_per_unit, e.currency) : "—"}
                  </td>
                  <td style={{ ...tdStyle, textAlign: "right", fontWeight: "500" }}>
                    {fmt(e.total_amount, e.currency)}
                  </td>
                  <td style={{ ...tdStyle, textAlign: "right" }}>
                    <button
                      onClick={() => setEditingExpenseId(e.id)}
                      style={{ background: "none", border: "none", cursor: "pointer", color: "var(--ink-3)", fontSize: "12px", marginRight: "6px" }}
                    >Edit</button>
                    <button
                      onClick={() => deleteExpense(e.id)}
                      style={{ background: "none", border: "none", cursor: "pointer", color: "var(--c-atrisk)", fontSize: "12px", opacity: 0.7 }}
                    >×</button>
                  </td>
                </tr>
              )
            ))}

            {/* Add medication row */}
            {showAddExpense && addExpenseCategory === "medication" ? (
              <ExpenseForm
                initial={EMPTY_EXPENSE}
                stimMedications={stimMedications}
                onSave={addExpense}
                onCancel={() => setShowAddExpense(false)}
              />
            ) : (
              <tr>
                <td colSpan={6} style={{ paddingTop: "8px" }}>
                  <button
                    onClick={() => { setAddExpenseCategory("medication"); setShowAddExpense(true); }}
                    style={{
                      background: "none", border: "none", cursor: "pointer",
                      color: "var(--ink-3)", fontSize: "12px", padding: "4px 0",
                    }}
                  >
                    + Add medication
                  </button>
                </td>
              </tr>
            )}

            {/* Medication subtotal */}
            {medExpenses.length > 0 && (
              <tr>
                <td colSpan={4} style={{ ...tdStyle, paddingTop: "10px", borderTop: "1px solid var(--hair)", color: "var(--ink-3)", fontSize: "12px" }}>
                  Medication subtotal
                </td>
                <td style={{ ...tdStyle, paddingTop: "10px", borderTop: "1px solid var(--hair)", textAlign: "right", fontWeight: "600" }}>
                  {fmt(medExpenses.reduce((s, e) => s + e.total_amount, 0), primaryCurrency)}
                </td>
                <td style={{ borderTop: "1px solid var(--hair)" }}></td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* ── 2. Other expenses ────────────────────────────────────────────────── */}
      <div style={{ marginBottom: "24px" }}>
        <p style={subheadStyle}>Other Expenses</p>
        <table style={tableStyle}>
          <thead>
            <tr>
              <th style={thStyle}>Category</th>
              <th style={thStyle}>Description</th>
              <th style={{ ...thStyle, textAlign: "right" }}>Amount</th>
              <th style={{ ...thStyle, width: "60px" }}></th>
            </tr>
          </thead>
          <tbody>
            {otherExpenses.map(e => (
              editingExpenseId === e.id ? (
                <ExpenseForm
                  key={e.id}
                  initial={{
                    category: e.category,
                    name: e.name,
                    quantity: e.quantity != null ? String(e.quantity) : "",
                    unit: e.unit ?? "",
                    cost_per_unit: e.cost_per_unit != null ? String(e.cost_per_unit) : "",
                    total_amount: String(e.total_amount),
                    currency: e.currency,
                  }}
                  stimMedications={stimMedications}
                  onSave={form => updateExpense(e.id, form)}
                  onCancel={() => setEditingExpenseId(null)}
                />
              ) : (
                <tr key={e.id}>
                  <td style={{ ...tdStyle, color: "var(--ink-2)" }}>{EXPENSE_CATEGORY_LABELS[e.category]}</td>
                  <td style={tdStyle}>{e.name}</td>
                  <td style={{ ...tdStyle, textAlign: "right", fontWeight: "500" }}>
                    {fmt(e.total_amount, e.currency)}
                  </td>
                  <td style={{ ...tdStyle, textAlign: "right" }}>
                    <button
                      onClick={() => setEditingExpenseId(e.id)}
                      style={{ background: "none", border: "none", cursor: "pointer", color: "var(--ink-3)", fontSize: "12px", marginRight: "6px" }}
                    >Edit</button>
                    <button
                      onClick={() => deleteExpense(e.id)}
                      style={{ background: "none", border: "none", cursor: "pointer", color: "var(--c-atrisk)", fontSize: "12px", opacity: 0.7 }}
                    >×</button>
                  </td>
                </tr>
              )
            ))}

            {showAddExpense && addExpenseCategory !== "medication" ? (
              <ExpenseForm
                initial={{ ...EMPTY_EXPENSE, category: addExpenseCategory }}
                stimMedications={[]}
                onSave={addExpense}
                onCancel={() => setShowAddExpense(false)}
              />
            ) : (
              <tr>
                <td colSpan={4} style={{ paddingTop: "8px" }}>
                  <button
                    onClick={() => { setAddExpenseCategory("monitoring"); setShowAddExpense(true); }}
                    style={{
                      background: "none", border: "none", cursor: "pointer",
                      color: "var(--ink-3)", fontSize: "12px", padding: "4px 0",
                    }}
                  >
                    + Add expense
                  </button>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* ── 3. Coverage & out-of-pocket ──────────────────────────────────────── */}
      <div style={{ marginBottom: "8px" }}>
        <p style={subheadStyle}>Coverage &amp; Out-of-Pocket</p>
        <table style={tableStyle}>
          <thead>
            <tr>
              <th style={thStyle}>Type</th>
              <th style={thStyle}>Provider</th>
              <th style={{ ...thStyle, textAlign: "right" }}>Amount covered</th>
              <th style={{ ...thStyle, width: "60px" }}></th>
            </tr>
          </thead>
          <tbody>
            {coverage.map(c => (
              editingCovId === c.id ? (
                <CoverageForm
                  key={c.id}
                  initial={{
                    coverage_type: c.coverage_type,
                    provider_name: c.provider_name ?? "",
                    amount: String(c.amount),
                    currency: c.currency,
                  }}
                  onSave={form => updateCoverage(c.id, form)}
                  onCancel={() => setEditingCovId(null)}
                />
              ) : (
                <tr key={c.id}>
                  <td style={{ ...tdStyle, color: "var(--ink-2)" }}>{COVERAGE_TYPE_LABELS[c.coverage_type as CoverageType] ?? c.coverage_type}</td>
                  <td style={tdStyle}>{c.provider_name ?? "—"}</td>
                  <td style={{ ...tdStyle, textAlign: "right", fontWeight: "500", color: "var(--c-optimal)" }}>
                    {fmt(c.amount, c.currency)}
                  </td>
                  <td style={{ ...tdStyle, textAlign: "right" }}>
                    <button
                      onClick={() => setEditingCovId(c.id)}
                      style={{ background: "none", border: "none", cursor: "pointer", color: "var(--ink-3)", fontSize: "12px", marginRight: "6px" }}
                    >Edit</button>
                    <button
                      onClick={() => deleteCoverage(c.id)}
                      style={{ background: "none", border: "none", cursor: "pointer", color: "var(--c-atrisk)", fontSize: "12px", opacity: 0.7 }}
                    >×</button>
                  </td>
                </tr>
              )
            ))}

            {showAddCoverage ? (
              <CoverageForm
                initial={EMPTY_COVERAGE}
                onSave={addCoverage}
                onCancel={() => setShowAddCoverage(false)}
              />
            ) : (
              <tr>
                <td colSpan={4} style={{ paddingTop: "8px" }}>
                  <button
                    onClick={() => setShowAddCoverage(true)}
                    style={{
                      background: "none", border: "none", cursor: "pointer",
                      color: "var(--ink-3)", fontSize: "12px", padding: "4px 0",
                    }}
                  >
                    + Add coverage
                  </button>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* ── Summary totals ────────────────────────────────────────────────────── */}
      {(expenses.length > 0 || coverage.length > 0) && (
        <div style={{
          marginTop: "16px",
          paddingTop: "16px",
          borderTop: "1.5px solid var(--hair)",
          display: "flex",
          flexDirection: "column",
          gap: "6px",
        }}>
          {expenses.length > 0 && (
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "13px", color: "var(--ink-2)" }}>
              <span>Gross total</span>
              <span>{fmt(totalExpenses, primaryCurrency)}</span>
            </div>
          )}
          {expenses.length > 0 && (
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "13px", color: "var(--ink-2)", alignItems: "center" }}>
              <label style={{ display: "flex", alignItems: "center", gap: "6px", cursor: "pointer", userSelect: "none" as const }}>
                <input
                  type="checkbox"
                  checked={includeGst}
                  onChange={e => setIncludeGst(e.target.checked)}
                  style={{ cursor: "pointer" }}
                />
                GST (9%)
              </label>
              <span>{includeGst ? `+ ${fmt(gstAmount, primaryCurrency)}` : "—"}</span>
            </div>
          )}
          {coverage.length > 0 && (
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "13px", color: "var(--c-optimal)" }}>
              <span>Coverage</span>
              <span>− {fmt(totalCoverage, primaryCurrency)}</span>
            </div>
          )}
          {expenses.length > 0 && (
            <div style={{
              display: "flex", justifyContent: "space-between",
              fontSize: "15px", fontWeight: "600",
              paddingTop: "6px", borderTop: "1px solid var(--hair)",
              color: "var(--ink)",
            }}>
              <span>Out of pocket</span>
              <span>{fmt(outOfPocket, primaryCurrency)}</span>
            </div>
          )}
        </div>
      )}

      {/* ── Import modal ──────────────────────────────────────────────────────── */}
      {showImport && (
        <FinancialsImportModal
          cycleId={cycleId}
          onImported={handleImported}
          onClose={() => setShowImport(false)}
        />
      )}
    </div>
  );
}
