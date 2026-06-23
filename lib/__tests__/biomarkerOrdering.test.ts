import { describe, it, expect } from "vitest";
import { NextRequest } from "next/server";
import {
  getDb,
  getDisplayCategories,
  getBiomarkersByCategory,
  reorderCategories,
  reorderBiomarkers,
} from "../db";
import { PATCH as patchCategoryOrder } from "../../app/api/cms/categories/order/route";
import { PATCH as patchBiomarkerOrder } from "../../app/api/cms/biomarkers/order/route";

function makeRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/cms/order", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function restoreCategoryOrder(ids: string[]) {
  reorderCategories(ids);
}

function restoreBiomarkerOrder(categoryId: string, ids: string[]) {
  reorderBiomarkers(categoryId, ids);
}

describe("biomarker library ordering", () => {
  it("migration 30 adds and backfills sort_order columns", () => {
    const db = getDb();
    const categoryCols = (db.prepare("PRAGMA table_info(categories)").all() as { name: string }[]).map(c => c.name);
    const biomarkerCols = (db.prepare("PRAGMA table_info(biomarkers)").all() as { name: string }[]).map(c => c.name);

    expect(categoryCols).toContain("sort_order");
    expect(biomarkerCols).toContain("sort_order");
    expect(getDisplayCategories().every(c => typeof c.sort_order === "number")).toBe(true);
    expect(getBiomarkersByCategory("heart").every(b => typeof b.sort_order === "number")).toBe(true);
  });

  it("persists category reorder and can restore the original order", () => {
    const original = getDisplayCategories().map(c => c.id);
    const next = [original[1], original[0], ...original.slice(2)];

    try {
      reorderCategories(next);
      expect(getDisplayCategories().map(c => c.id).slice(0, 2)).toEqual(next.slice(0, 2));
    } finally {
      restoreCategoryOrder(original);
    }
  });

  it("rejects duplicate or incomplete category order payloads", () => {
    const original = getDisplayCategories().map(c => c.id);
    expect(() => reorderCategories([original[0], original[0], ...original.slice(2)])).toThrow(/Duplicate category id/);
    expect(() => reorderCategories(original.slice(1))).toThrow(/Expected .* category id/);
  });

  it("persists biomarker reorder within one category and can restore it", () => {
    const original = getBiomarkersByCategory("heart").map(b => b.id);
    const next = [original[1], original[0], ...original.slice(2)];

    try {
      reorderBiomarkers("heart", next);
      expect(getBiomarkersByCategory("heart").map(b => b.id).slice(0, 2)).toEqual(next.slice(0, 2));
    } finally {
      restoreBiomarkerOrder("heart", original);
    }
  });

  it("rejects cross-category or partial biomarker order payloads", () => {
    const heart = getBiomarkersByCategory("heart").map(b => b.id);
    const metabolic = getBiomarkersByCategory("metabolic").map(b => b.id);

    expect(() => reorderBiomarkers("heart", [metabolic[0], ...heart.slice(1)])).toThrow(/Unknown biomarker id/);
    expect(() => reorderBiomarkers("heart", heart.slice(1))).toThrow(/Expected .* biomarker id/);
  });

  it("category order API persists valid order and returns errors for malformed payloads", async () => {
    const original = getDisplayCategories().map(c => c.id);
    const next = [original[1], original[0], ...original.slice(2)];

    try {
      const ok = await patchCategoryOrder(makeRequest({ categoryIds: next }));
      expect(ok.status).toBe(200);
      expect(getDisplayCategories().map(c => c.id).slice(0, 2)).toEqual(next.slice(0, 2));

      const bad = await patchCategoryOrder(makeRequest({ categoryIds: [next[0], next[0]] }));
      expect(bad.status).toBe(400);
    } finally {
      restoreCategoryOrder(original);
    }
  });

  it("biomarker order API persists valid order and returns errors for malformed payloads", async () => {
    const original = getBiomarkersByCategory("heart").map(b => b.id);
    const next = [original[1], original[0], ...original.slice(2)];

    try {
      const ok = await patchBiomarkerOrder(makeRequest({ categoryId: "heart", biomarkerIds: next }));
      expect(ok.status).toBe(200);
      expect(getBiomarkersByCategory("heart").map(b => b.id).slice(0, 2)).toEqual(next.slice(0, 2));

      const bad = await patchBiomarkerOrder(makeRequest({ categoryId: "heart", biomarkerIds: [next[0], next[0]] }));
      expect(bad.status).toBe(400);
    } finally {
      restoreBiomarkerOrder("heart", original);
    }
  });
});
