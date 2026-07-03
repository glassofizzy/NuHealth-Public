/**
 * Shared types for IVF stim document extraction.
 * Used by both the API route (app/api/ivf/extract/route.ts)
 * and the UI components (StimDocUpload, StimExtractReview).
 */

import type { Medication, StimLabValues, TriggerData } from "@/lib/db";

export interface StimExtractResult {
  date: string | null;
  medications: Medication[];
  labs: StimLabValues;
  follicles: number[];
  endo_thickness: number | null;
  trigger: TriggerData | null;
  clinical_notes: string | null;
  /** True when PII patterns were detected in the document before sending to cloud Vision */
  piiDetected?: boolean;
  /** List of detected PII field names (e.g. ["patient name", "NRIC"]) */
  piiFields?: string[];
}
