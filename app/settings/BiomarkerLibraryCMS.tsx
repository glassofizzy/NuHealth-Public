"use client";
import { useState, useEffect, useCallback, useRef } from "react";
import { useScrollSpy } from "./useScrollSpy";
import Icon from "@/components/ui/Icon";

/* ─── Types ──────────────────────────────────────────────────────────────── */

interface Category { id: string; name: string; description: string | null; }

interface ProposedRange {
  ref_min: number | null;
  ref_max: number | null;
  optimal_min: number | null;
  optimal_max: number | null;
  ref_text: string | null;
  gender: "M" | "F" | null;
  age_min: number | null;
  age_max: number | null;
  cycle_phase: string | null;
  label: string | null;
  ethnicity: string | null;
}

interface PendingProposal {
  canonicalName: string;
  categoryId: string;
  description: string;
  unit: string;
  phaseDependent: boolean;
  genderDependent: boolean;
  volatilityClass?: string | null;
  likelyChanges?: boolean;
  referenceRanges?: ProposedRange[];
  aliases?: string[];
  correlations?: Array<{ name: string; direction: "positive" | "negative"; note: string }>;
  source: string;
  fuzzyMatch: { id: string; name: string; distance: number } | null;
  // legacy flat fields
  refMin?: number | null;
  refMax?: number | null;
  optimalMin?: number | null;
  optimalMax?: number | null;
  refText?: string | null;
}

interface PendingItem {
  id: string;
  biomarker_id: string;
  raw_name: string;
  unit: string | null;
  status: "pending" | "approved" | "rejected";
  llm_source: string | null;
  proposed: PendingProposal;
  created_at: string;
}

interface Biomarker {
  id: string;
  name: string;
  unit: string | null;
  category_id: string;
  description: string | null;
  phase_dependent: number;
  gender_dependent: number;
  likely_changes: number;
  qualitative_expected: string | null;
  retest_interval_days: number | null;
  volatility_class: string | null;
  sort_order: number | null;
  is_derived?: boolean;
}

const VOLATILITY_CLASSES = [
  { value: "stable_genetic",       label: "Genetic / stable (timeless)" },
  { value: "structural_imaging",   label: "Structural imaging (24 mo)" },
  { value: "lipid",                label: "Lipid (12 mo)" },
  { value: "ovarian_reserve",      label: "Ovarian reserve (12 mo)" },
  { value: "nutrient",             label: "Nutrient (12 mo)" },
  { value: "glycemic",             label: "Glycemic (3 mo)" },
  { value: "liver_enzyme",         label: "Liver enzyme (3 mo)" },
  { value: "inflammation",         label: "Inflammation (8 wk)" },
  { value: "reproductive_hormone", label: "Reproductive hormone (6 mo, cycle-aware)" },
  { value: "urine",                label: "Urine (4 wk)" },
] as const;

interface RefRange {
  id: string;
  biomarker_id: string;
  cycle_phase: string | null;
  gender: string | null;
  age_min: number | null;
  age_max: number | null;
  ref_min: number | null;
  ref_max: number | null;
  optimal_min: number | null;
  optimal_max: number | null;
  ref_min_inclusive: number;
  ref_max_inclusive: number;
}

interface Correlation {
  id: string;
  related_id: string;
  related_name: string;
  direction: "positive" | "negative";
  note: string | null;
}

interface Panel { id: string; name: string; }

const CYCLE_PHASES = [
  "Menstruation", "Follicular", "Mid-cycle", "Luteal", "IVF stim",
  "Pregnancy - 1st Trimester", "Pregnancy - 2nd Trimester", "Pregnancy - 3rd Trimester",
];

function moveById<T>(items: T[], fromId: string, toId: string, getId: (item: T) => string): T[] {
  const from = items.findIndex(item => getId(item) === fromId);
  const to = items.findIndex(item => getId(item) === toId);
  if (from < 0 || to < 0 || from === to) return items;
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

function replaceCategoryItems(all: Biomarker[], categoryId: string, nextCategoryItems: Biomarker[]): Biomarker[] {
  const queue = [...nextCategoryItems];
  return all.map(b => b.category_id === categoryId ? queue.shift()! : b);
}

/* ─── Main component ─────────────────────────────────────────────────────── */

export default function BiomarkerLibraryCMS() {
  const [categories, setCategories] = useState<Category[]>([]);
  const [biomarkers, setBiomarkers] = useState<Biomarker[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [expandedCats, setExpandedCats] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState("");

  // Pending-review state
  const [pending, setPending] = useState<PendingItem[]>([]);
  const [pendingSelected, setPendingSelected] = useState<PendingItem | null>(null);
  const [expandedPending, setExpandedPending] = useState(true);

  // Category management state
  const [hoveredCatId, setHoveredCatId] = useState<string | null>(null);
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [editingCatName, setEditingCatName] = useState("");
  const [catNameError, setCatNameError] = useState("");
  const [confirmDeleteCatId, setConfirmDeleteCatId] = useState<string | null>(null);
  const [deleteCatError, setDeleteCatError] = useState<Record<string, string>>({});
  const [newCatMode, setNewCatMode] = useState(false);
  const [newCatName, setNewCatName] = useState("");
  const [newCatSaving, setNewCatSaving] = useState(false);
  const [newCatError, setNewCatError] = useState("");
  const [orderError, setOrderError] = useState("");
  const [draggingCatId, setDraggingCatId] = useState<string | null>(null);
  const [draggingBio, setDraggingBio] = useState<{ categoryId: string; biomarkerId: string } | null>(null);

  // Load categories + all biomarkers + pending reviews on mount
  useEffect(() => {
    fetch("/api/cms/categories").then(r => r.json()).then((data: Category[]) => {
      setCategories(data);
      // Expand first category by default
      if (data.length > 0) setExpandedCats({ [data[0].id]: true });
    });
    loadAllBiomarkers();
    loadPending();
  }, []);

  function loadAllBiomarkers() {
    fetch("/api/cms/biomarkers").then(r => r.json()).then((data: Biomarker[]) => {
      setBiomarkers(data);
    });
  }

  function reloadBiomarkers(newCatId?: string) {
    loadAllBiomarkers();
    if (newCatId) {
      setExpandedCats(prev => ({ ...prev, [newCatId]: true }));
    }
  }

  function loadPending() {
    fetch("/api/admin/biomarkers")
      .then(r => r.json())
      .then((d: { items: PendingItem[] }) => setPending(d.items.filter(p => p.status === "pending")));
  }

  async function actionPending(pendingId: string, action: "approve" | "reject" | "merge", mergeIntoId?: string) {
    const res = await fetch("/api/admin/biomarkers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: pendingId, action, mergeIntoId }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { error?: string };
      alert(`Action failed${body.error ? `: ${body.error}` : ""}`);
      return;
    }
    setPendingSelected(null);
    loadPending();
    loadAllBiomarkers();
    // Expand the target category so the updated biomarker is visible
    if (action === "approve") {
      const item = pending.find(p => p.id === pendingId);
      if (item) setExpandedCats(prev => ({ ...prev, [item.proposed.categoryId]: true }));
    }
    if (action === "merge" && mergeIntoId) {
      const bio = biomarkers.find(b => b.id === mergeIntoId);
      if (bio) setExpandedCats(prev => ({ ...prev, [bio.category_id]: true }));
    }
  }

  const toggleCat = (id: string) => setExpandedCats(prev => ({ ...prev, [id]: !prev[id] }));
  const orderingDisabled = search.trim().length > 0;

  async function reorderCategory(fromId: string, toId: string) {
    if (orderingDisabled || fromId === toId) return;
    const prev = categories;
    const next = moveById(categories, fromId, toId, c => c.id);
    if (next === categories) return;
    setCategories(next);
    setOrderError("");

    const res = await fetch("/api/cms/categories/order", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ categoryIds: next.map(c => c.id) }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { error?: string };
      setCategories(prev);
      setOrderError(body.error ?? "Could not save category order");
    }
  }

  async function reorderBiomarker(categoryId: string, fromId: string, toId: string) {
    if (orderingDisabled || fromId === toId) return;
    const prev = biomarkers;
    const categoryItems = biomarkers.filter(b => b.category_id === categoryId);
    const nextCategoryItems = moveById(categoryItems, fromId, toId, b => b.id);
    if (nextCategoryItems === categoryItems) return;
    const next = replaceCategoryItems(biomarkers, categoryId, nextCategoryItems);
    setBiomarkers(next);
    setOrderError("");

    const res = await fetch("/api/cms/biomarkers/order", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ categoryId, biomarkerIds: nextCategoryItems.map(b => b.id) }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { error?: string };
      setBiomarkers(prev);
      setOrderError(body.error ?? "Could not save biomarker order");
    }
  }

  // ── Category CRUD ──────────────────────────────────────────────────────────

  function startEditCat(id: string, name: string) {
    setEditingCatId(id);
    setEditingCatName(name);
    setCatNameError("");
  }

  async function saveCatName(id: string) {
    const trimmed = editingCatName.trim();
    if (!trimmed) {
      setEditingCatId(null);
      setCatNameError("");
      return;
    }
    const duplicate = categories.some(c => c.id !== id && c.name.toLowerCase() === trimmed.toLowerCase());
    if (duplicate) {
      setCatNameError("Name already in use");
      return;
    }
    // Optimistic update
    const prev = categories.find(c => c.id === id)?.name ?? trimmed;
    setCategories(cats => cats.map(c => c.id === id ? { ...c, name: trimmed } : c));
    setEditingCatId(null);
    setCatNameError("");
    const res = await fetch(`/api/cms/categories/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: trimmed }),
    });
    if (!res.ok) {
      // Revert
      setCategories(cats => cats.map(c => c.id === id ? { ...c, name: prev } : c));
      setCatNameError("Save failed — try again");
    }
  }

  async function deleteCat(id: string) {
    setDeleteCatError(prev => { const n = { ...prev }; delete n[id]; return n; });
    const res = await fetch(`/api/cms/categories/${id}`, { method: "DELETE" });
    if (res.ok) {
      setCategories(cats => cats.filter(c => c.id !== id));
      setConfirmDeleteCatId(null);
    } else {
      const body = await res.json().catch(() => ({}));
      setDeleteCatError(prev => ({ ...prev, [id]: body.error ?? "Cannot delete" }));
      setConfirmDeleteCatId(null);
    }
  }

  async function addCategory() {
    const trimmed = newCatName.trim();
    if (!trimmed) { setNewCatMode(false); setNewCatName(""); return; }
    const duplicate = categories.some(c => c.name.toLowerCase() === trimmed.toLowerCase());
    if (duplicate) { setNewCatError("Name already in use"); return; }
    setNewCatSaving(true);
    const res = await fetch("/api/cms/categories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: trimmed }),
    });
    setNewCatSaving(false);
    if (res.ok) {
      const cat: Category = await res.json();
      setCategories(prev => [...prev, cat]);
      setExpandedCats(prev => ({ ...prev, [cat.id]: true }));
      setNewCatMode(false);
      setNewCatName("");
      setNewCatError("");
    } else {
      setNewCatError("Could not create category");
    }
  }

  // ──────────────────────────────────────────────────────────────────────────

  const grouped: Record<string, Biomarker[]> = {};
  for (const cat of categories) {
    const q = search.toLowerCase();
    grouped[cat.id] = biomarkers
      .filter(b => b.category_id === cat.id)
      .filter(b => !q || b.name.toLowerCase().includes(q));
  }

  const selectedBio = biomarkers.find(b => b.id === selectedId) ?? null;
  const selectedCat = categories.find(c => c.id === selectedBio?.category_id) ?? null;

  return (
    <div style={{ display: "flex", flex: 1, minHeight: 0, gap: 22, alignItems: "stretch" }}>
      {/* ── Panel 1: Sidebar ── */}
      <div className="cms-sidecard" style={{ width: 320, display: "flex", flexDirection: "column", overflow: "hidden", flexShrink: 0 }}>
        <div style={{ padding: "14px 14px 6px" }}>
          <div style={{ fontSize: 10.5, textTransform: "uppercase", letterSpacing: "0.1em", color: "var(--ink-4)", fontWeight: 600 }}>Biomarkers</div>
        </div>

        <input
          type="text"
          placeholder="Search…"
          value={search}
          onChange={e => { setSearch(e.target.value); if (e.target.value) setExpandedCats(prev => { const next = { ...prev }; categories.forEach(c => { next[c.id] = true; }); return next; }); }}
          className="cms-input"
          style={{ margin: "8px 14px 6px", width: "auto" }}
        />
        {orderError && (
          <div style={{ margin: "0 8px 6px", padding: "6px 8px", borderRadius: 5, background: "var(--c-atrisk-soft)", color: "var(--c-atrisk)", fontSize: 11 }}>
            {orderError}
          </div>
        )}

        <div style={{ flex: 1, overflowY: "auto", padding: "4px 8px" }}>

          {/* ── Pending Review section ── */}
          {pending.length > 0 && (
            <div style={{ marginBottom: 8, borderRadius: 6, border: "1px solid var(--c-borderline)", overflow: "hidden" }}>
              <button
                onClick={() => setExpandedPending(v => !v)}
                style={{ display: "flex", alignItems: "center", gap: 8, width: "100%", padding: "8px 10px", background: "var(--c-borderline-soft)", border: "none", fontSize: 12, fontWeight: 600, cursor: "pointer", color: "var(--c-borderline)", textAlign: "left" }}
              >
                <span style={{ flex: 1 }}>⚠ Needs Review</span>
                <span style={{ background: "var(--c-borderline)", color: "#fff", borderRadius: 999, fontSize: 11, padding: "1px 7px", fontWeight: 700 }}>{pending.length}</span>
                <span style={{ fontSize: 9, color: "var(--c-borderline)", marginLeft: 2 }}>{expandedPending ? "▼" : "▶"}</span>
              </button>
              {expandedPending && (
                <div style={{ paddingBottom: 4 }}>
                  {pending.map(p => (
                    <button
                      key={p.id}
                      onClick={() => { setPendingSelected(p); setSelectedId(null); }}
                      style={{ display: "block", width: "100%", padding: "7px 12px", background: pendingSelected?.id === p.id ? "var(--surface)" : "transparent", border: "none", borderTop: "1px solid var(--hair)", textAlign: "left", cursor: "pointer" }}
                    >
                      <div style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-2)" }}>{p.raw_name}</div>
                      <div style={{ fontSize: 10, color: "var(--ink-3)", marginTop: 2 }}>→ {p.proposed.canonicalName}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {categories.map(cat => {
            const items = grouped[cat.id] ?? [];
            const isExpanded = !!expandedCats[cat.id];
            const hasItems = items.length > 0;
            const isEditing = editingCatId === cat.id;
            const isConfirmingDelete = confirmDeleteCatId === cat.id;
            const catErr = deleteCatError[cat.id];

            return (
              <div
                key={cat.id}
                onDragOver={e => {
                  if (!orderingDisabled && draggingCatId) e.preventDefault();
                }}
                onDrop={e => {
                  e.preventDefault();
                  if (draggingCatId) reorderCategory(draggingCatId, cat.id);
                  setDraggingCatId(null);
                }}
                style={{ marginBottom: 4 }}
              >
                {isEditing ? (
                  /* ── Inline rename row ── */
                  <div style={{ padding: "4px 6px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                      <input
                        autoFocus
                        value={editingCatName}
                        onChange={e => { setEditingCatName(e.target.value); setCatNameError(""); }}
                        onKeyDown={e => {
                          if (e.key === "Enter") { e.preventDefault(); saveCatName(cat.id); }
                          if (e.key === "Escape") { setEditingCatId(null); setCatNameError(""); }
                        }}
                        onBlur={() => saveCatName(cat.id)}
                        style={{ flex: 1, padding: "5px 8px", border: `1px solid ${catNameError ? "var(--c-atrisk)" : "var(--c-optimal)"}`, borderRadius: 5, background: "var(--surface)", color: "var(--ink)", fontSize: 13, outline: "none" }}
                      />
                      <button
                        onMouseDown={e => { e.preventDefault(); setEditingCatId(null); setCatNameError(""); }}
                        style={{ background: "transparent", border: "none", color: "var(--ink-3)", cursor: "pointer", fontSize: 14, padding: "4px 6px", lineHeight: 1 }}
                      >✕</button>
                    </div>
                    {catNameError && (
                      <div style={{ fontSize: 11, color: "var(--c-atrisk)", marginTop: 3, paddingLeft: 2 }}>{catNameError}</div>
                    )}
                  </div>
                ) : (
                  /* ── Normal category row ── */
                  <div
                    onMouseEnter={() => setHoveredCatId(cat.id)}
                    onMouseLeave={() => { setHoveredCatId(null); setConfirmDeleteCatId(null); }}
                    style={{ position: "relative" }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
                      <span
                        draggable={!orderingDisabled}
                        onDragStart={e => {
                          if (orderingDisabled) return;
                          e.dataTransfer.effectAllowed = "move";
                          setDraggingCatId(cat.id);
                        }}
                        onDragEnd={() => setDraggingCatId(null)}
                        title={orderingDisabled ? "Clear search to reorder" : "Drag category"}
                        style={{ width: 16, color: orderingDisabled ? "var(--ink-4)" : "var(--ink-3)", cursor: orderingDisabled ? "not-allowed" : "grab", fontSize: 12, lineHeight: 1, textAlign: "center", userSelect: "none", opacity: orderingDisabled ? 0.35 : 1 }}
                      >
                        ⋮⋮
                      </span>
                      <button
                        onClick={() => (hasItems || !isEditing) && toggleCat(cat.id)}
                        style={{ display: "flex", alignItems: "center", gap: 8, width: "100%", padding: "8px 8px", borderRadius: 6, background: draggingCatId === cat.id ? "var(--surface)" : "transparent", border: "none", color: hasItems ? "var(--ink)" : "var(--ink-4)", fontSize: 13, fontWeight: 500, cursor: "pointer", textAlign: "left" }}
                      >
                        <span style={{ width: 12, color: "var(--c-optimal)", fontSize: 9, flexShrink: 0 }}>
                          {isExpanded ? "▼" : "▶"}
                        </span>
                        <span style={{ flex: 1 }}>{cat.name}</span>
                        <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", minWidth: 22, height: 22, borderRadius: 999, background: "var(--c-optimal-soft)", color: "var(--c-optimal)", fontSize: 11, fontWeight: 600 }}>
                          {items.length}
                        </span>
                      </button>
                    </div>

                    {/* Hover action buttons */}
                    {hoveredCatId === cat.id && !isConfirmingDelete && (
                      <div style={{ position: "absolute", right: 6, top: "50%", transform: "translateY(-50%)", display: "flex", gap: 2, alignItems: "center" }}>
                        <button
                          onClick={e => { e.stopPropagation(); startEditCat(cat.id, cat.name); }}
                          title="Rename category"
                          style={{ background: "var(--surface)", border: "1px solid var(--hair)", borderRadius: 999, color: "var(--ink-3)", cursor: "pointer", fontSize: 11, padding: "3px 6px", lineHeight: 1 }}
                        ><Icon name="edit" size={14} /></button>
                        {items.length === 0 && (
                          <button
                            onClick={e => { e.stopPropagation(); setConfirmDeleteCatId(cat.id); }}
                            title="Delete category"
                            style={{ background: "var(--surface)", border: "1px solid var(--hair)", borderRadius: 999, color: "var(--ink-3)", cursor: "pointer", fontSize: 11, padding: "3px 6px", lineHeight: 1 }}
                          ><Icon name="trash" size={14} /></button>
                        )}
                      </div>
                    )}

                    {/* Delete confirmation inline */}
                    {isConfirmingDelete && (
                      <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "4px 8px 6px", background: "var(--c-atrisk-soft)", borderRadius: "0 0 6px 6px", borderTop: "1px solid var(--c-atrisk)" }}>
                        <span style={{ fontSize: 11, color: "var(--c-atrisk)", flex: 1 }}>Delete "{cat.name}"?</span>
                        <button
                          onClick={e => { e.stopPropagation(); deleteCat(cat.id); }}
                          style={{ padding: "3px 8px", borderRadius: 999, background: "var(--c-atrisk)", color: "#fff", border: "none", fontSize: 11, cursor: "pointer", fontWeight: 500 }}
                        >Delete</button>
                        <button
                          onClick={e => { e.stopPropagation(); setConfirmDeleteCatId(null); }}
                          style={{ background: "transparent", border: "none", color: "var(--ink-3)", cursor: "pointer", fontSize: 13, padding: "2px 4px" }}
                        >✕</button>
                      </div>
                    )}
                  </div>
                )}

                {/* Delete error (e.g. 409 from API) */}
                {catErr && (
                  <div style={{ fontSize: 11, color: "var(--c-atrisk)", padding: "2px 10px 6px" }}>{catErr}</div>
                )}

                {isExpanded && hasItems && (
                  <div style={{ paddingLeft: 12, display: "flex", flexDirection: "column", gap: 2 }}>
                    {items.map(bm => (
                      <div
                        key={bm.id}
                        onDragOver={e => {
                          if (!orderingDisabled && draggingBio?.categoryId === cat.id) e.preventDefault();
                        }}
                        onDrop={e => {
                          e.preventDefault();
                          if (draggingBio?.categoryId === cat.id) reorderBiomarker(cat.id, draggingBio.biomarkerId, bm.id);
                          setDraggingBio(null);
                        }}
                        style={{ display: "flex", alignItems: "stretch", gap: 2 }}
                      >
                        <span
                          draggable={!orderingDisabled}
                          onDragStart={e => {
                            if (orderingDisabled) return;
                            e.dataTransfer.effectAllowed = "move";
                            setDraggingBio({ categoryId: cat.id, biomarkerId: bm.id });
                          }}
                          onDragEnd={() => setDraggingBio(null)}
                          title={orderingDisabled ? "Clear search to reorder" : "Drag biomarker"}
                          style={{ width: 16, color: orderingDisabled ? "var(--ink-4)" : "var(--ink-3)", cursor: orderingDisabled ? "not-allowed" : "grab", fontSize: 12, lineHeight: "32px", textAlign: "center", userSelect: "none", opacity: orderingDisabled ? 0.35 : 1 }}
                        >
                          ⋮⋮
                        </span>
                        <button
                          onClick={() => { setSelectedId(bm.id); }}
                          style={{ display: "flex", flex: 1, flexDirection: "column", gap: 2, padding: "8px 10px", borderRadius: 8, background: selectedId === bm.id ? "var(--c-optimal-soft)" : "transparent", border: "1px solid transparent", cursor: "pointer", textAlign: "left", color: selectedId === bm.id ? "var(--c-optimal)" : "var(--ink-2)" }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <span style={{ fontSize: 13, fontWeight: selectedId === bm.id ? 600 : 500 }}>{bm.name}</span>
                          </div>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}

          {/* ── New category row ── */}
          <div style={{ marginTop: 8, paddingBottom: 8 }}>
            {newCatMode ? (
              <div style={{ padding: "4px 6px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                  <input
                    autoFocus
                    value={newCatName}
                    placeholder="Category name…"
                    onChange={e => { setNewCatName(e.target.value); setNewCatError(""); }}
                    onKeyDown={e => {
                      if (e.key === "Enter") { e.preventDefault(); addCategory(); }
                      if (e.key === "Escape") { setNewCatMode(false); setNewCatName(""); setNewCatError(""); }
                    }}
                    onBlur={() => addCategory()}
                    style={{ flex: 1, padding: "5px 8px", border: `1px solid ${newCatError ? "var(--c-atrisk)" : "var(--c-optimal)"}`, borderRadius: 5, background: "var(--surface)", color: "var(--ink)", fontSize: 13, outline: "none" }}
                    disabled={newCatSaving}
                  />
                  <button
                    onMouseDown={e => { e.preventDefault(); setNewCatMode(false); setNewCatName(""); setNewCatError(""); }}
                    style={{ background: "transparent", border: "none", color: "var(--ink-3)", cursor: "pointer", fontSize: 14, padding: "4px 6px", lineHeight: 1 }}
                  >✕</button>
                </div>
                {newCatError && (
                  <div style={{ fontSize: 11, color: "var(--c-atrisk)", marginTop: 3, paddingLeft: 2 }}>{newCatError}</div>
                )}
              </div>
            ) : (
              <button
                onClick={() => { setNewCatMode(true); setNewCatName(""); setNewCatError(""); }}
                style={{ display: "flex", alignItems: "center", gap: 6, width: "100%", padding: "7px 8px", borderRadius: 999, background: "transparent", border: "1px dashed var(--hair)", color: "var(--ink-3)", fontSize: 12, cursor: "pointer", textAlign: "left" }}
              >
                <span style={{ fontSize: 14, lineHeight: 1 }}>+</span>
                New Category
              </button>
            )}
          </div>
        </div>
      </div>

      {/* ── Panel 2: Detail Editor ── */}
      {pendingSelected ? (
        <PendingReviewPanel
          item={pendingSelected}
          categories={categories}
          biomarkers={biomarkers}
          onAction={actionPending}
          onClose={() => setPendingSelected(null)}
        />
      ) : selectedBio ? (
        <BiomarkerDetail
          bio={selectedBio}
          categoryName={selectedCat?.name ?? ""}
          categories={categories}
          onUpdated={reloadBiomarkers}
        />
      ) : (
        <div className="cms-card" style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--ink-3)", fontSize: 14 }}>
          Select a biomarker to edit
        </div>
      )}
    </div>
  );
}

/* ─── Pending Review panel ───────────────────────────────────────────────── */

function PendingReviewPanel({
  item, categories, biomarkers, onAction, onClose,
}: {
  item: PendingItem;
  categories: Category[];
  biomarkers: Biomarker[];
  onAction: (pendingId: string, action: "approve" | "reject" | "merge", mergeIntoId?: string) => Promise<void>;
  onClose: () => void;
}) {
  const [acting, setActing] = useState(false);
  const [mergeMode, setMergeMode] = useState(false);
  const [mergeSearch, setMergeSearch] = useState("");
  const [mergeTarget, setMergeTarget] = useState("");

  const p = item.proposed;
  const catName = categories.find(c => c.id === p.categoryId)?.name ?? p.categoryId;
  const ghostCat = categories.find(c => {
    const ghostBio = biomarkers.find(b => b.id === item.biomarker_id);
    return ghostBio && c.id === ghostBio.category_id;
  });

  const filteredBios = biomarkers.filter(b =>
    b.id !== item.biomarker_id &&
    (!mergeSearch || b.name.toLowerCase().includes(mergeSearch.toLowerCase()))
  ).slice(0, 50);

  async function act(action: "approve" | "reject" | "merge") {
    if (action === "merge" && !mergeTarget) return;
    setActing(true);
    await onAction(item.id, action, action === "merge" ? mergeTarget : undefined);
    setActing(false);
  }

  const rowStyle: React.CSSProperties = { display: "flex", gap: 16, marginBottom: 14 };
  const labelStyle: React.CSSProperties = { fontSize: 10, textTransform: "uppercase" as const, letterSpacing: "0.07em", color: "var(--ink-3)", fontWeight: 500, marginBottom: 5 };
  const valueStyle: React.CSSProperties = { fontSize: 13, color: "var(--ink)" };

  return (
    <div className="cms-card" style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
      {/* Header */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", padding: "20px 24px", borderBottom: "2px solid var(--c-borderline)", background: "var(--surface)" }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: "var(--c-borderline)", background: "var(--c-borderline-soft)", padding: "2px 10px", borderRadius: 999 }}>⚠ Needs Review</span>
          </div>
          <h2 style={{ fontSize: 24, fontFamily: "var(--font-serif, 'Instrument Serif', serif)", margin: "0 0 4px", color: "var(--ink)" }}>{item.raw_name}</h2>
          <div style={{ fontSize: 11, color: "var(--ink-3)" }}>Auto-created during PDF extraction — review the AI proposal below</div>
        </div>
        <button onClick={onClose} style={{ background: "transparent", border: "none", color: "var(--ink-3)", cursor: "pointer", fontSize: 18, padding: "4px" }}>✕</button>
      </div>

      <div style={{ flex: 1, overflowY: "auto", padding: 24 }}>
        {/* Side-by-side comparison */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20, marginBottom: 28 }}>
          {/* As extracted */}
          <div style={{ padding: "16px 18px", borderRadius: 8, border: "1px solid var(--hair)", background: "var(--surface)" }}>
            <div style={{ fontSize: 11, textTransform: "uppercase" as const, letterSpacing: "0.08em", color: "var(--ink-3)", fontWeight: 600, marginBottom: 14 }}>As Extracted</div>
            <div style={rowStyle}>
              <div style={{ flex: 1 }}>
                <div style={labelStyle}>Name</div>
                <div style={valueStyle}>{item.raw_name}</div>
              </div>
            </div>
            <div style={rowStyle}>
              <div style={{ flex: 1 }}>
                <div style={labelStyle}>Unit</div>
                <div style={valueStyle}>{item.unit ?? "—"}</div>
              </div>
            </div>
            <div style={rowStyle}>
              <div style={{ flex: 1 }}>
                <div style={labelStyle}>Category (from PDF)</div>
                <div style={{ ...valueStyle, color: "var(--ink-3)" }}>{ghostCat?.name ?? "—"}</div>
              </div>
            </div>
            <div style={rowStyle}>
              <div style={{ flex: 1 }}>
                <div style={labelStyle}>Description</div>
                <div style={{ ...valueStyle, color: "var(--ink-3)", fontStyle: "italic" }}>—</div>
              </div>
            </div>
          </div>

          {/* AI proposal */}
          <div style={{ padding: "16px 18px", borderRadius: 8, border: "1px solid var(--c-optimal)", background: "var(--c-optimal-soft)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              <div style={{ fontSize: 11, textTransform: "uppercase" as const, letterSpacing: "0.08em", color: "var(--c-optimal)", fontWeight: 600 }}>AI Proposal</div>
              {item.llm_source && (
                <div style={{ fontSize: 10, color: "var(--c-optimal)", opacity: 0.8 }}>Source: {item.llm_source}</div>
              )}
            </div>
            <div style={rowStyle}>
              <div style={{ flex: 1 }}>
                <div style={{ ...labelStyle, color: "var(--c-optimal)" }}>Canonical Name</div>
                <div style={{ ...valueStyle, fontWeight: 500 }}>{p.canonicalName}</div>
              </div>
            </div>
            <div style={rowStyle}>
              <div style={{ flex: 1 }}>
                <div style={{ ...labelStyle, color: "var(--c-optimal)" }}>Unit</div>
                <div style={valueStyle}>{p.unit || "—"}</div>
              </div>
            </div>
            <div style={rowStyle}>
              <div style={{ flex: 1 }}>
                <div style={{ ...labelStyle, color: "var(--c-optimal)" }}>Category</div>
                <div style={{ ...valueStyle, fontWeight: 500 }}>{catName}</div>
              </div>
            </div>
            <div style={rowStyle}>
              <div style={{ flex: 1 }}>
                <div style={{ ...labelStyle, color: "var(--c-optimal)" }}>Description</div>
                <div style={valueStyle}>{p.description || "—"}</div>
              </div>
            </div>
            {(p.phaseDependent || p.genderDependent || p.volatilityClass || p.likelyChanges) && (
              <div style={{ display: "flex", gap: 6, marginTop: 4, flexWrap: "wrap" as const }}>
                {p.phaseDependent && <span style={{ fontSize: 10, padding: "2px 8px", borderRadius: 999, background: "var(--c-optimal)", color: "var(--surface)" }}>Phase-dependent</span>}
                {p.genderDependent && <span style={{ fontSize: 10, padding: "2px 8px", borderRadius: 999, background: "var(--c-optimal)", color: "var(--surface)" }}>Gender-dependent</span>}
                {p.volatilityClass && <span style={{ fontSize: 10, padding: "2px 8px", borderRadius: 999, background: "var(--surface)", border: "1px solid var(--hair)", color: "var(--ink-2)" }}>{p.volatilityClass.replace(/_/g, " ")}</span>}
                {p.likelyChanges && <span style={{ fontSize: 10, padding: "2px 8px", borderRadius: 999, background: "var(--c-atrisk-soft, #fef2f2)", color: "var(--c-atrisk, #b91c1c)" }}>Volatile</span>}
              </div>
            )}
            {/* Reference ranges */}
            {((p.referenceRanges?.length ?? 0) > 0 || p.refMin != null || p.refMax != null || p.refText) && (
              <div style={{ ...rowStyle, marginTop: 10 }}>
                <div style={{ flex: 1 }}>
                  <div style={{ ...labelStyle, color: "var(--c-optimal)" }}>Reference Ranges</div>
                  {(p.referenceRanges?.length ? p.referenceRanges : [{
                    ref_min: p.refMin ?? null, ref_max: p.refMax ?? null,
                    optimal_min: p.optimalMin ?? null, optimal_max: p.optimalMax ?? null,
                    ref_text: p.refText ?? null, label: "Adults",
                    gender: null, age_min: null, age_max: null, cycle_phase: null, ethnicity: null,
                  }]).map((r, i) => (
                    <div key={i} style={{ fontSize: 12, color: "var(--ink-2)", marginBottom: 2 }}>
                      <span style={{ fontWeight: 500, color: "var(--ink-3)", marginRight: 4 }}>{r.label ?? "—"}</span>
                      {r.ethnicity && <span style={{ fontSize: 10, color: "var(--ink-3)", marginRight: 4 }}>[{r.ethnicity}]</span>}
                      {r.ref_text
                        ? r.ref_text
                        : [r.ref_min, r.ref_max].filter(v => v != null).join(" – ")}
                      {(r.optimal_min != null || r.optimal_max != null) && (
                        <span style={{ color: "var(--ink-3)", fontSize: 11, marginLeft: 5 }}>
                          optimal {[r.optimal_min, r.optimal_max].filter(v => v != null).join("–")}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
            {/* Aliases */}
            {(p.aliases?.length ?? 0) > 0 && (
              <div style={{ ...rowStyle, marginTop: 6 }}>
                <div style={{ flex: 1 }}>
                  <div style={{ ...labelStyle, color: "var(--c-optimal)" }}>Aliases</div>
                  <div style={{ display: "flex", flexWrap: "wrap" as const, gap: 4 }}>
                    {p.aliases!.map(a => (
                      <span key={a} style={{ fontSize: 11, padding: "2px 7px", borderRadius: 999, background: "var(--c-optimal)", color: "var(--surface)" }}>{a}</span>
                    ))}
                  </div>
                </div>
              </div>
            )}
            {/* Correlations */}
            {(p.correlations?.length ?? 0) > 0 && (
              <div style={{ ...rowStyle, marginTop: 6 }}>
                <div style={{ flex: 1 }}>
                  <div style={{ ...labelStyle, color: "var(--c-optimal)" }}>Correlations</div>
                  {p.correlations!.map((c, i) => (
                    <div key={i} style={{ fontSize: 11, color: "var(--ink-2)", marginBottom: 2 }}>
                      <span style={{ fontWeight: 500 }}>{c.direction === "positive" ? "↑" : "↓"} {c.name}</span>
                      {c.note && <span style={{ color: "var(--ink-3)", marginLeft: 4 }}>— {c.note}</span>}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Fuzzy match hint */}
        {p.fuzzyMatch && (
          <div style={{ padding: "10px 14px", borderRadius: 6, background: "var(--surface)", border: "1px solid var(--hair)", marginBottom: 20, fontSize: 12, color: "var(--ink-2)" }}>
            💡 Similar existing biomarker found: <strong>{p.fuzzyMatch.name}</strong> — consider using "Merge into existing" below.
          </div>
        )}

        {/* Action buttons */}
        <div style={{ borderTop: "1px solid var(--hair)", paddingTop: 20 }}>
          {!mergeMode ? (
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" as const }}>
              <button
                onClick={() => act("approve")}
                disabled={acting}
                style={{ ...pillBtn, opacity: acting ? 0.5 : 1 }}
              >
                {acting ? "Applying…" : "✓ Apply Proposal"}
              </button>
              <button
                onClick={() => setMergeMode(true)}
                disabled={acting}
                style={{ ...ghostBtn }}
              >
                Merge into existing…
              </button>
              <button
                onClick={() => act("reject")}
                disabled={acting}
                style={{ ...ghostBtn, color: "var(--c-atrisk)", borderColor: "var(--c-atrisk)" }}
              >
                Dismiss
              </button>
            </div>
          ) : (
            <div>
              <div style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-2)", marginBottom: 10 }}>
                Merge "{item.raw_name}" into — all historical results will move to the target biomarker and the duplicate will be deleted.
              </div>
              <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                <input
                  autoFocus
                  placeholder="Search biomarkers…"
                  value={mergeSearch}
                  onChange={e => { setMergeSearch(e.target.value); setMergeTarget(""); }}
                  style={{ ...inputStyle, flex: 1 }}
                />
              </div>
              {mergeSearch && (
                <div style={{ maxHeight: 200, overflowY: "auto", border: "1px solid var(--hair)", borderRadius: 6, marginBottom: 10 }}>
                  {filteredBios.length === 0 ? (
                    <div style={{ padding: "10px 12px", fontSize: 12, color: "var(--ink-3)" }}>No matches</div>
                  ) : filteredBios.map(b => (
                    <button
                      key={b.id}
                      onClick={() => { setMergeTarget(b.id); setMergeSearch(b.name); }}
                      style={{ display: "block", width: "100%", padding: "8px 12px", background: mergeTarget === b.id ? "var(--c-optimal-soft)" : "var(--surface)", border: "none", borderBottom: "1px solid var(--hair)", textAlign: "left", cursor: "pointer", fontSize: 12, color: "var(--ink)" }}
                    >
                      {b.name}
                      <span style={{ fontSize: 10, color: "var(--ink-3)", marginLeft: 6 }}>
                        {categories.find(c => c.id === b.category_id)?.name ?? b.category_id}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  onClick={() => act("merge")}
                  disabled={!mergeTarget || acting}
                  style={{ ...pillBtn, opacity: (!mergeTarget || acting) ? 0.5 : 1 }}
                >
                  {acting ? "Merging…" : "Merge"}
                </button>
                <button onClick={() => { setMergeMode(false); setMergeSearch(""); setMergeTarget(""); }} style={ghostBtn}>Cancel</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ─── Biomarker detail (right panel) ────────────────────────────────────── */

function BiomarkerDetail({
  bio, categoryName, categories, onUpdated,
}: {
  bio: Biomarker;
  categoryName: string;
  categories: Category[];
  onUpdated: (newCatId?: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useState(112);
  useEffect(() => { if (headerRef.current) setOffset(headerRef.current.offsetHeight); }, [bio.id]);

  const [status, setStatus] = useState<"idle" | "saving" | "saved">("idle");
  const flushRef = useRef<(() => void) | null>(null);
  useEffect(() => { setStatus("idle"); }, [bio.id]);

  const sections = [
    { id: "bsec-metadata", label: "Metadata" },
    { id: "bsec-ranges", label: "Reference Ranges" },
    { id: "bsec-correlations", label: "Related Markers" },
    { id: "bsec-aliases", label: "Aliases" },
  ];
  const { activeId, scrollTo } = useScrollSpy(scrollRef, sections.map(s => s.id), offset);

  return (
    <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
      <div ref={scrollRef} style={{ flex: 1, overflowY: "auto", position: "relative" }}>
        {/* Sticky header card + pill tabs */}
        <div ref={headerRef} style={{ position: "sticky", top: 0, zIndex: 5, background: "var(--bg)", paddingBottom: 16 }}>
          <div className="cms-card" style={{ padding: "20px 24px 14px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <h2 style={{ fontSize: 30, fontFamily: "var(--font-serif, 'Instrument Serif', serif)", margin: "0 0 2px", color: "var(--c-optimal)" }}>{bio.name}</h2>
              {bio.is_derived && (
                <span
                  title="Auto-computed from other biomarkers — not measured directly"
                  style={{ fontSize: 10, fontWeight: 600, letterSpacing: 0.3, textTransform: "uppercase", color: "var(--ink-3)", background: "var(--surface-2, var(--surface))", border: "1px solid var(--border)", borderRadius: 999, padding: "1px 8px", lineHeight: "16px" }}
                >
                  Derived
                </span>
              )}
            </div>
            <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--ink-3)", marginBottom: 14 }}>{categoryName}</div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {sections.map(s => (
                <button key={s.id} onClick={() => scrollTo(s.id)} className={`cms-tab ${activeId === s.id ? "active" : ""}`}>
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Stacked section cards — one per tab */}
        <section id="bsec-metadata" className="cms-card" style={{ scrollMarginTop: offset, marginBottom: 16 }}>
          <SectionHeading>Metadata</SectionHeading>
          <MetadataTab
            bio={bio} categories={categories}
            onUpdated={newCatId => onUpdated(newCatId)}
            onStatus={setStatus}
            registerFlush={fn => { flushRef.current = fn; }}
          />
        </section>
        <section id="bsec-ranges" className="cms-card" style={{ scrollMarginTop: offset, marginBottom: 16 }}>
          <SectionHeading>Reference Ranges</SectionHeading>
          <RangesTab bioId={bio.id} />
        </section>
        <section id="bsec-correlations" className="cms-card" style={{ scrollMarginTop: offset, marginBottom: 16 }}>
          <SectionHeading>Related Markers</SectionHeading>
          <RelatedTab bioId={bio.id} />
        </section>
        <section id="bsec-aliases" className="cms-card" style={{ scrollMarginTop: offset, marginBottom: 16, minHeight: 280 }}>
          <SectionHeading>Aliases</SectionHeading>
          <AliasesTab bioId={bio.id} />
        </section>

        {/* Floating save bar */}
        <div className="cms-savebar">
          <div>
            <span style={{ fontSize: 12, color: status === "saved" ? "var(--c-optimal)" : "var(--ink-3)" }}>
              {status === "saving" ? "Saving…" : status === "saved" ? "Saved ✓" : "Auto-saves as you edit"}
            </span>
            <button onClick={() => flushRef.current?.()} className="cms-pill">Save</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return <div className="cms-sectitle" style={{ padding: "28px 24px 0" }}>{children}</div>;
}

/* ─── Tab: Metadata ──────────────────────────────────────────────────────── */

function MetadataTab({ bio, categories, onUpdated, onStatus, registerFlush }: {
  bio: Biomarker; categories: Category[];
  onUpdated: (newCatId?: string) => void;
  onStatus: (s: "idle" | "saving" | "saved") => void;
  registerFlush: (fn: () => void) => void;
}) {
  const [name, setName] = useState(bio.name);
  const [unit, setUnit] = useState(bio.unit ?? "");
  const [catId, setCatId] = useState(bio.category_id);
  const [desc, setDesc] = useState(bio.description ?? "");
  const [phaseDep, setPhaseDep] = useState(!!bio.phase_dependent);
  const [genderDep, setGenderDep] = useState(!!bio.gender_dependent);
  const [volatile, setVolatile] = useState(!!bio.likely_changes);
  const [volatilityClass, setVolatilityClass] = useState<string>(bio.volatility_class ?? "");
  const [retestOverride, setRetestOverride] = useState<string>(bio.retest_interval_days != null ? String(bio.retest_interval_days) : "");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setName(bio.name); setUnit(bio.unit ?? ""); setCatId(bio.category_id);
    setDesc(bio.description ?? ""); setPhaseDep(!!bio.phase_dependent);
    setGenderDep(!!bio.gender_dependent); setVolatile(!!bio.likely_changes);
    setVolatilityClass(bio.volatility_class ?? "");
    setRetestOverride(bio.retest_interval_days != null ? String(bio.retest_interval_days) : "");
  }, [bio.id]);

  const initialRetestStr = bio.retest_interval_days != null ? String(bio.retest_interval_days) : "";
  const dirty = name !== bio.name || unit !== (bio.unit ?? "") || catId !== bio.category_id ||
    desc !== (bio.description ?? "") || phaseDep !== !!bio.phase_dependent ||
    genderDep !== !!bio.gender_dependent || volatile !== !!bio.likely_changes ||
    volatilityClass !== (bio.volatility_class ?? "") ||
    retestOverride !== initialRetestStr;

  const wordCount = desc.trim() ? desc.trim().split(/\s+/).length : 0;
  const overLimit = wordCount > 20;

  async function save() {
    onStatus("saving");
    try {
      const retestParsed = retestOverride.trim() === "" ? null : Number(retestOverride);
      const res = await fetch(`/api/cms/biomarkers/${bio.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(), unit: unit.trim() || null, category_id: catId,
          description: desc.trim() || null,
          phase_dependent: phaseDep ? 1 : 0, gender_dependent: genderDep ? 1 : 0, likely_changes: volatile ? 1 : 0,
          volatility_class: volatilityClass || null,
          retest_interval_days: retestParsed != null && Number.isFinite(retestParsed) ? retestParsed : null,
        }),
      });
      if (!res.ok) throw new Error(`Save failed (${res.status})`);
      onStatus("saved"); onUpdated(catId);
    } catch (err) {
      onStatus("idle"); alert(String(err));
    }
  }

  // Immediate (debounced) auto-save. The sticky Save button flushes any pending save.
  useEffect(() => {
    registerFlush(() => { if (timer.current) clearTimeout(timer.current); save(); });
  });
  useEffect(() => {
    if (!dirty) return;
    onStatus("saving");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { save(); }, 700);
    return () => { if (timer.current) clearTimeout(timer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, unit, catId, desc, phaseDep, genderDep, volatile, volatilityClass, retestOverride]);

  return (
    <div style={{ padding: "8px 24px 24px" }}>
      <div className="cms-2col" style={{ marginTop: 4 }}>
        <FieldRow label="Name">
          <input value={name} onChange={e => setName(e.target.value)} style={inputStyle} />
        </FieldRow>
        <FieldRow label="Unit">
          <input value={unit} onChange={e => setUnit(e.target.value)} placeholder="e.g. pmol/L" style={inputStyle} />
        </FieldRow>
        <FieldRow label="Category">
          <select value={catId} onChange={e => setCatId(e.target.value)} style={inputStyle}>
            {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </FieldRow>
        <FieldRow label="Volatility class">
          <select value={volatilityClass} onChange={e => setVolatilityClass(e.target.value)} style={inputStyle}>
            <option value="">— Inherit default (nutrient) —</option>
            {VOLATILITY_CLASSES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
          <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 4 }}>
            Drives freshness scoring + temporal compatibility. See REQUIREMENTS.md §8c.
          </div>
        </FieldRow>
      </div>

      <FieldRow label={`Description (${wordCount}/20 words)`}>
        <textarea
          value={desc}
          onChange={e => setDesc(e.target.value)}
          style={{ ...inputStyle, minHeight: 80, resize: "vertical" as const }}
        />
        {overLimit && <div style={{ fontSize: 11, color: "var(--c-atrisk)", marginTop: 4 }}>Limit is 20 words.</div>}
      </FieldRow>

      <div style={{ borderTop: "1px solid var(--hair)", borderBottom: "1px solid var(--hair)", padding: "16px 0", margin: "4px 0 20px", display: "flex", flexDirection: "column" as const, gap: 12 }}>
        <ToggleRow label="Phase-dependent (menstrual cycle / pregnancy)" checked={phaseDep} onChange={setPhaseDep} />
        <ToggleRow label="Gender-dependent (different ranges for male / female)" checked={genderDep} onChange={setGenderDep} />
        <ToggleRow label="Volatile (likely changes within weeks)" checked={volatile} onChange={setVolatile} />
      </div>

      <div style={{ marginTop: 8 }}>
        <button type="button" onClick={() => setShowAdvanced(s => !s)}
          style={{ ...ghostBtn, fontSize: 11 }}>
          {showAdvanced ? "▾" : "▸"} Advanced override
        </button>
        {showAdvanced && (
          <FieldRow label="Retest interval (days, override)">
            <input value={retestOverride} onChange={e => setRetestOverride(e.target.value.replace(/[^0-9]/g, ""))}
              placeholder="(use class default)" style={inputStyle} inputMode="numeric" />
            <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 4 }}>
              Per-biomarker override. Leave blank to use the class default. Treatment rules
              (e.g., TSH 42d post-levothyroxine) still apply on top.
            </div>
          </FieldRow>
        )}
      </div>
    </div>
  );
}

/* ─── Tab: Reference Ranges ─────────────────────────────────────────────── */

function RangesTab({ bioId }: { bioId: string }) {
  const [ranges, setRanges] = useState<RefRange[]>([]);
  const [loading, setLoading] = useState(true);

  function load() {
    setLoading(true);
    fetch(`/api/cms/biomarkers/${bioId}/ranges`)
      .then(r => r.json())
      .then((d: RefRange[]) => { setRanges(d); setLoading(false); });
  }

  useEffect(() => { load(); }, [bioId]);

  async function addRange() {
    const res = await fetch(`/api/cms/biomarkers/${bioId}/ranges`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ref_min: 0, ref_max: 100, optimal_min: 0, optimal_max: 100 }),
    });
    if (res.ok) load();
  }

  async function updateRange(id: string, field: string, value: number | string | null) {
    await fetch(`/api/cms/biomarkers/${bioId}/ranges/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [field]: value }),
    });
    // optimistic update
    setRanges(prev => prev.map(r => r.id === id ? { ...r, [field]: value } : r));
  }

  async function deleteRange(id: string) {
    await fetch(`/api/cms/biomarkers/${bioId}/ranges/${id}`, { method: "DELETE" });
    setRanges(prev => prev.filter(r => r.id !== id));
  }

  if (loading) return <div style={{ padding: 24, color: "var(--ink-3)", fontSize: 13 }}>Loading…</div>;

  return (
    <div style={{ padding: "8px 24px 24px" }}>
      <div style={{ padding: "10px 14px", borderRadius: 6, background: "var(--c-optimal-soft)", border: "1px solid var(--c-optimal)", color: "var(--c-optimal)", fontSize: 12, marginBottom: 20 }}>
        Range edits take effect immediately. Historical result colors and chart bands update on the next page load.
      </div>

      {ranges.length === 0 ? (
        <div style={{ textAlign: "center", padding: "48px 20px", color: "var(--ink-3)" }}>
          <div style={{ fontSize: 40, opacity: 0.4, marginBottom: 12 }}>⊘</div>
          <div style={{ fontSize: 14, fontWeight: 500, marginBottom: 4 }}>No reference ranges yet</div>
          <div style={{ fontSize: 12 }}>Add one to define normal and optimal values.</div>
        </div>
      ) : (
        <div style={{ marginBottom: 16, borderRadius: 6, border: "1px solid var(--hair)", overflow: "hidden" }}>
          {/* Header */}
          <div style={{ display: "flex", gap: 6, padding: "8px 10px", background: "var(--surface)", fontSize: 10, textTransform: "uppercase" as const, letterSpacing: "0.07em", color: "var(--ink-3)", fontWeight: 500, borderBottom: "1px solid var(--hair)" }}>
            {["Phase", "Gender", "Age min", "Age max", "Ref min", "Ref max", "Opt min", "Opt max", ""].map((h, i) => (
              <div key={i} style={{ flex: [2, 1, 0.8, 0.8, 0.8, 0.8, 0.8, 0.8, 0.6][i] }}>{h}</div>
            ))}
          </div>
          {ranges.map(r => (
            <RangeRow key={r.id} range={r} onChange={updateRange} onDelete={deleteRange} />
          ))}
        </div>
      )}

      <button onClick={addRange} style={ghostBtn}>+ Add Range</button>
    </div>
  );
}

function RangeRow({ range, onChange, onDelete }: {
  range: RefRange;
  onChange: (id: string, field: string, value: number | string | null) => void;
  onDelete: (id: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  // Local draft values so the input shows what the user is typing without firing
  // a PUT on every keystroke. The PUT fires onBlur once editing is complete.
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  const cellStyle: React.CSSProperties = { padding: "5px 6px", border: "1px solid var(--hair)", borderRadius: 4, background: "var(--surface)", color: "var(--ink)", fontSize: 12, outline: "none", width: "100%" };
  const numStyle: React.CSSProperties = { ...cellStyle, fontFamily: "'JetBrains Mono', monospace" };

  const numFields = ["age_min", "age_max", "ref_min", "ref_max", "optimal_min", "optimal_max"] as const;

  return (
    <div style={{ display: "flex", gap: 6, padding: "8px 10px", alignItems: "center", borderBottom: "1px solid var(--hair)" }}>
      <div style={{ flex: 2 }}>
        <select value={range.cycle_phase ?? ""} onChange={e => onChange(range.id, "cycle_phase", e.target.value || null)} style={{ ...cellStyle }}>
          <option value="">—</option>
          {CYCLE_PHASES.map(p => <option key={p} value={p}>{p}</option>)}
        </select>
      </div>
      <div style={{ flex: 1 }}>
        <select value={range.gender ?? ""} onChange={e => onChange(range.id, "gender", e.target.value || null)} style={{ ...cellStyle }}>
          <option value="">All</option>
          <option value="M">Male</option>
          <option value="F">Female</option>
        </select>
      </div>
      {numFields.map(field => (
        <div key={field} style={{ flex: 0.8 }}>
          <input
            type="number"
            value={field in drafts ? drafts[field] : (range[field] != null ? String(range[field]) : "")}
            onChange={e => setDrafts(prev => ({ ...prev, [field]: e.target.value }))}
            onBlur={e => {
              const val = e.target.value === "" ? null : parseFloat(e.target.value);
              setDrafts(prev => { const n = { ...prev }; delete n[field]; return n; });
              onChange(range.id, field, isNaN(val as number) ? null : val);
            }}
            style={numStyle}
          />
        </div>
      ))}
      <div style={{ flex: 0.6, display: "flex", justifyContent: "center" }}>
        {confirming ? (
          <span style={{ fontSize: 11, display: "flex", gap: 4 }}>
            <button onClick={() => { onDelete(range.id); setConfirming(false); }} style={{ padding: "3px 7px", borderRadius: 999, background: "var(--c-atrisk-soft)", color: "var(--c-atrisk)", border: "none", fontSize: 11, cursor: "pointer" }}>Delete</button>
            <button onClick={() => setConfirming(false)} style={{ padding: "3px 5px", background: "transparent", color: "var(--ink-3)", border: "none", cursor: "pointer" }}>✕</button>
          </span>
        ) : (
          <button onClick={() => setConfirming(true)} style={{ background: "transparent", color: "var(--ink-3)", border: "none", fontSize: 14, cursor: "pointer", padding: "4px 6px" }}><Icon name="trash" size={15} /></button>
        )}
      </div>
    </div>
  );
}

/* ─── Tab: Related Markers ───────────────────────────────────────────────── */

function RelatedTab({ bioId }: { bioId: string }) {
  const [panels, setPanels] = useState<Panel[]>([]);
  const [allPanels, setAllPanels] = useState<Panel[]>([]);
  const [corrs, setCorrs] = useState<Correlation[]>([]);
  const [allBios, setAllBios] = useState<{ id: string; name: string }[]>([]);
  const [addCorrMode, setAddCorrMode] = useState(false);
  const [newRelatedId, setNewRelatedId] = useState("");
  const [newDirection, setNewDirection] = useState<"positive" | "negative">("positive");
  const [newNote, setNewNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [relatedVaccines, setRelatedVaccines] = useState<{ id: string; vaccine_name: string; role: string }[]>([]);

  function loadPanels() {
    fetch(`/api/cms/biomarkers/${bioId}/panels`).then(r => r.json()).then(setPanels);
    fetch("/api/cms/panels").then(r => r.json()).then(setAllPanels);
  }
  function loadCorrs() {
    fetch(`/api/cms/biomarkers/${bioId}/correlations`).then(r => r.json()).then(setCorrs);
    fetch("/api/cms/biomarkers").then(r => r.json()).then((d: { id: string; name: string }[]) => setAllBios(d.filter(b => b.id !== bioId)));
  }

  useEffect(() => {
    loadPanels(); loadCorrs();
    fetch(`/api/cms/biomarkers/${bioId}/vaccines`).then(r => r.json()).then(setRelatedVaccines).catch(() => setRelatedVaccines([]));
  }, [bioId]);

  async function removeFromPanel(panelId: string) {
    await fetch(`/api/cms/biomarkers/${bioId}/panels`, {
      method: "DELETE", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ panelId }),
    });
    loadPanels();
  }

  async function addToPanel(panelId: string) {
    await fetch(`/api/cms/biomarkers/${bioId}/panels`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ panelId }),
    });
    loadPanels();
  }

  async function removeCorr(relatedId: string) {
    await fetch(`/api/cms/biomarkers/${bioId}/correlations`, {
      method: "DELETE", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ relatedId }),
    });
    loadCorrs();
  }

  async function updateCorrNote(relatedId: string, note: string) {
    await fetch(`/api/cms/biomarkers/${bioId}/correlations`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ relatedId, note }),
    });
    setCorrs(prev => prev.map(c => c.related_id === relatedId ? { ...c, note } : c));
  }

  async function addCorr() {
    if (!newRelatedId) return;
    setSaving(true);
    await fetch(`/api/cms/biomarkers/${bioId}/correlations`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ relatedId: newRelatedId, direction: newDirection, note: newNote || null }),
    });
    setSaving(false); setAddCorrMode(false); setNewRelatedId(""); setNewNote(""); setNewDirection("positive");
    loadCorrs();
  }

  const unassignedPanels = allPanels.filter(p => !panels.find(pp => pp.id === p.id));

  return (
    <div style={{ padding: "8px 24px 24px" }}>
      {/* Panels */}
      <div style={{ marginBottom: 28 }}>
        <div style={sectionTitle}>Clinical Panels</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
          {panels.length === 0 && <span style={{ fontSize: 12, color: "var(--ink-3)" }}>Not in any panel</span>}
          {panels.map(p => (
            <span key={p.id} style={chipStyle}>
              {p.name}
              <button onClick={() => removeFromPanel(p.id)} style={chipRemoveBtn}>×</button>
            </span>
          ))}
        </div>
        {unassignedPanels.length > 0 && (
          <select
            defaultValue=""
            onChange={e => { if (e.target.value) { addToPanel(e.target.value); e.target.value = ""; } }}
            style={{ padding: "6px 8px", borderRadius: 4, border: "1px dashed var(--hair)", background: "transparent", color: "var(--ink-3)", fontSize: 12, cursor: "pointer" }}
          >
            <option value="">Add to panel…</option>
            {unassignedPanels.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
      </div>

      {/* Correlations */}
      <div>
        <div style={sectionTitle}>Correlations</div>
        {corrs.length === 0 && !addCorrMode && (
          <div style={{ fontSize: 12, color: "var(--ink-3)", padding: "10px 12px", background: "var(--surface)", borderRadius: 6, marginBottom: 12 }}>No correlations yet.</div>
        )}
        {corrs.length > 0 && (
          <div style={{ marginBottom: 12, borderRadius: 6, border: "1px solid var(--hair)", overflow: "hidden" }}>
            <div style={{ display: "flex", gap: 8, padding: "7px 10px", background: "var(--surface)", fontSize: 10, textTransform: "uppercase" as const, letterSpacing: "0.07em", color: "var(--ink-3)", fontWeight: 500, borderBottom: "1px solid var(--hair)" }}>
              <div style={{ flex: 2 }}>Biomarker</div>
              <div style={{ flex: 1.2 }}>Direction</div>
              <div style={{ flex: 2 }}>Note</div>
              <div style={{ flex: 0.6 }} />
            </div>
            {corrs.map(c => <CorrRow key={c.id} corr={c} onRemove={removeCorr} onNoteChange={updateCorrNote} />)}
          </div>
        )}

        {addCorrMode ? (
          <div style={{ padding: "14px 16px", borderRadius: 6, border: "1px solid var(--hair)", background: "var(--surface)", display: "flex", flexDirection: "column" as const, gap: 12 }}>
            <div style={{ display: "flex", gap: 8 }}>
              <select value={newRelatedId} onChange={e => setNewRelatedId(e.target.value)} style={{ flex: 2, ...smallInput }}>
                <option value="">Select biomarker…</option>
                {allBios.filter(b => !corrs.find(c => c.related_id === b.id)).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
              <div style={{ display: "flex", borderRadius: 4, overflow: "hidden", border: "1px solid var(--hair)", flexShrink: 0 }}>
                {(["positive", "negative"] as const).map(d => (
                  <button key={d} onClick={() => setNewDirection(d)} style={{ padding: "6px 10px", background: newDirection === d ? "var(--ink)" : "transparent", color: newDirection === d ? "var(--bg)" : "var(--ink-2)", border: "none", fontSize: 11, cursor: "pointer" }}>
                    {d === "positive" ? "Positive ↑↑" : "Negative ↑↓"}
                  </button>
                ))}
              </div>
            </div>
            <input value={newNote} onChange={e => setNewNote(e.target.value)} placeholder="Note (optional)…" style={smallInput} />
            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={addCorr} disabled={!newRelatedId || saving} style={{ ...pillBtn, opacity: (!newRelatedId || saving) ? 0.5 : 1 }}>Add</button>
              <button onClick={() => setAddCorrMode(false)} style={ghostBtn}>Cancel</button>
            </div>
          </div>
        ) : (
          <button onClick={() => setAddCorrMode(true)} style={ghostBtn}>+ Add Correlation</button>
        )}
      </div>

      {/* Related Vaccines (read-only — managed in the Vaccines library) */}
      <div style={{ marginTop: 28 }}>
        <div style={sectionTitle}>Related Vaccines</div>
        {relatedVaccines.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--ink-3)" }}>Not linked to any vaccine.</div>
        ) : (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {relatedVaccines.map(v => (
              <span key={v.id} style={chipStyle}>{v.vaccine_name} · {v.role}</span>
            ))}
          </div>
        )}
        <a href="/settings/library/vaccines" style={{ display: "inline-block", marginTop: 10, fontSize: 12, color: "var(--c-optimal)", textDecoration: "none" }}>
          Edit links in the Vaccines library →
        </a>
      </div>
    </div>
  );
}

function CorrRow({ corr, onRemove, onNoteChange }: { corr: Correlation; onRemove: (id: string) => void; onNoteChange: (id: string, note: string) => void }) {
  const [editNote, setEditNote] = useState(corr.note ?? "");
  const [confirming, setConfirming] = useState(false);

  return (
    <div style={{ display: "flex", gap: 8, padding: "8px 10px", alignItems: "center", borderBottom: "1px solid var(--hair)" }}>
      <div style={{ flex: 2, fontSize: 13 }}>{corr.related_name}</div>
      <div style={{ flex: 1.2 }}>
        <span style={{ fontSize: 11, padding: "3px 8px", borderRadius: 999, background: corr.direction === "positive" ? "var(--c-optimal-soft)" : "var(--c-atrisk-soft)", color: corr.direction === "positive" ? "var(--c-optimal)" : "var(--c-atrisk)" }}>
          {corr.direction === "positive" ? "Positive ↑↑" : "Negative ↑↓"}
        </span>
      </div>
      <div style={{ flex: 2 }}>
        <input
          value={editNote}
          onChange={e => setEditNote(e.target.value)}
          onBlur={() => onNoteChange(corr.related_id, editNote)}
          placeholder="Add note…"
          style={{ ...smallInput, width: "100%" }}
        />
      </div>
      <div style={{ flex: 0.6, display: "flex", justifyContent: "center" }}>
        {confirming ? (
          <span style={{ fontSize: 11, display: "flex", gap: 4 }}>
            <button onClick={() => onRemove(corr.related_id)} style={{ padding: "3px 7px", borderRadius: 999, background: "var(--c-atrisk-soft)", color: "var(--c-atrisk)", border: "none", fontSize: 11, cursor: "pointer" }}>Remove</button>
            <button onClick={() => setConfirming(false)} style={{ background: "transparent", color: "var(--ink-3)", border: "none", cursor: "pointer", fontSize: 12 }}>✕</button>
          </span>
        ) : (
          <button onClick={() => setConfirming(true)} style={{ background: "transparent", color: "var(--ink-3)", border: "none", fontSize: 12, cursor: "pointer", padding: "4px 6px" }}>Remove</button>
        )}
      </div>
    </div>
  );
}

/* ─── Tab: Aliases ───────────────────────────────────────────────────────── */

function AliasesTab({ bioId }: { bioId: string }) {
  const [aliases, setAliases] = useState<string[]>([]);
  const [input, setInput] = useState("");
  const [saving, setSaving] = useState(false);

  function load() {
    fetch(`/api/cms/biomarkers/${bioId}/aliases`).then(r => r.json()).then(setAliases);
  }

  useEffect(() => { load(); }, [bioId]);

  async function add() {
    if (!input.trim()) return;
    setSaving(true);
    await fetch(`/api/cms/biomarkers/${bioId}/aliases`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ alias: input.trim() }),
    });
    setInput(""); setSaving(false); load();
  }

  async function remove(alias: string) {
    await fetch(`/api/cms/biomarkers/${bioId}/aliases`, {
      method: "DELETE", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ alias }),
    });
    setAliases(prev => prev.filter(a => a !== alias));
  }

  return (
    <div style={{ padding: "8px 24px 24px" }}>
      {aliases.length === 0 && (
        <div style={{ fontSize: 12, color: "var(--ink-3)", marginBottom: 16 }}>No aliases yet. Add lab report name variants that should map to this biomarker during extraction.</div>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
        {aliases.map(a => (
          <span key={a} style={chipStyle}>
            {a}
            <button onClick={() => remove(a)} style={chipRemoveBtn}>×</button>
          </span>
        ))}
      </div>

      <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
        <input
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => e.key === "Enter" && add()}
          placeholder="e.g. Luteinising Hormone"
          style={{ ...inputStyle, flex: 1 }}
        />
        <button onClick={add} disabled={!input.trim() || saving} style={{ ...pillBtn, opacity: !input.trim() ? 0.5 : 1 }}>
          Add Alias
        </button>
      </div>

      <div style={{ fontSize: 12, color: "var(--ink-3)", fontStyle: "italic" }}>
        These are lab report name variants that get matched to this biomarker during extraction. Aliases are stored case-insensitively.
      </div>
    </div>
  );
}

/* ─── Tiny shared components ─────────────────────────────────────────────── */

function FieldRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ marginBottom: 20 }}>
      <label style={{ display: "block", fontSize: 11, textTransform: "uppercase" as const, letterSpacing: "0.07em", color: "var(--ink-3)", fontWeight: 500, marginBottom: 8 }}>{label}</label>
      {children}
    </div>
  );
}

function ToggleRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13, color: "var(--ink)", cursor: "pointer" }}>
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} style={{ width: 16, height: 16, cursor: "pointer" }} />
      {label}
    </label>
  );
}

/* ─── Shared styles ──────────────────────────────────────────────────────── */

const inputStyle: React.CSSProperties = {
  width: "100%", padding: "10px 12px", border: "1px solid var(--hair)", borderRadius: 10,
  background: "var(--surface-2)", color: "var(--ink)", fontSize: 14, outline: "none",
};

const smallInput: React.CSSProperties = {
  padding: "7px 10px", border: "1px solid var(--hair)", borderRadius: 8,
  background: "var(--surface-2)", color: "var(--ink)", fontSize: 12, outline: "none",
};

const pillBtn: React.CSSProperties = {
  padding: "8px 16px", borderRadius: 999, background: "var(--c-optimal)", color: "var(--surface)",
  fontSize: 13, border: "none", cursor: "pointer", fontWeight: 500,
};

const ghostBtn: React.CSSProperties = {
  padding: "8px 14px", borderRadius: 999, background: "var(--surface)", border: "1px solid var(--hair)",
  color: "var(--ink-2)", fontSize: 13, cursor: "pointer",
};

const chipStyle: React.CSSProperties = {
  display: "inline-flex", alignItems: "center", gap: 6, padding: "5px 12px",
  borderRadius: 999, background: "var(--c-optimal-soft)", color: "var(--c-optimal)", fontSize: 12,
};

const chipRemoveBtn: React.CSSProperties = {
  background: "transparent", color: "var(--c-optimal)", border: "none",
  fontSize: 16, cursor: "pointer", padding: "0 2px", lineHeight: "1",
};

const sectionTitle: React.CSSProperties = {
  fontSize: 11, textTransform: "uppercase", letterSpacing: "0.08em",
  color: "var(--ink-3)", fontWeight: 500, marginBottom: 12,
};
