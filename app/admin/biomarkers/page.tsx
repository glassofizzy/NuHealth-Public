import { getPendingBiomarkers } from "@/lib/biomarkerEnrich";
import AdminClient from "./AdminClient";

export default function AdminBiomarkersPage() {
  const items = getPendingBiomarkers();
  return (
    <div style={{ maxWidth: 720, margin: "0 auto", padding: "2rem 1rem" }}>
      <h1 style={{ fontSize: "1.4rem", fontWeight: 700, marginBottom: "0.25rem" }}>
        New biomarker review
      </h1>
      <p style={{ color: "var(--ink-2)", fontSize: "0.88rem", marginBottom: "2rem" }}>
        Biomarkers extracted from reports that don&apos;t match any existing catalog entry.
        Claude has proposed metadata — review and approve or reject each one.
      </p>
      <AdminClient initialItems={items} />
    </div>
  );
}
