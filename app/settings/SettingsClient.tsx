"use client";
import Link from "next/link";
import { useState, useEffect } from "react";
import BiomarkerLibraryCMS from "./BiomarkerLibraryCMS";
import VaccineLibraryCMS from "./VaccineLibraryCMS";
import DrugLibraryCMS from "./DrugLibraryCMS";
import NutritionLibraryCMS from "./NutritionLibraryCMS";
import ProcedureLibraryCMS from "./ProcedureLibraryCMS";
import LibraryNav from "./LibraryNav";
import AISettingsTab from "./AISettingsTab";
import HealthProfileTab from "./HealthProfileTab";
import TracesTab from "./TracesTab";
import UploadClient from "../upload/UploadClient";
import { SETTINGS_TABS, type SettingsTabId } from "./settingsTabs";

interface Props {
  activeTab: SettingsTabId;
  librarySection?: "biomarkers" | "vaccines" | "treatments" | "nutrition" | "procedures";
  dataAiSection?: "data" | "ai" | "traces";
}

const DATA_AI_SECTIONS: { id: "data" | "ai" | "traces"; label: string }[] = [
  { id: "data", label: "Data & recovery" },
  { id: "ai", label: "AI prompts" },
  { id: "traces", label: "Traces" },
];

export default function SettingsClient({ activeTab, librarySection = "biomarkers", dataAiSection = "data" }: Props) {
  const [aiDirty, setAiDirty] = useState(false);

  return (
    <>
      {/* Compact sticky header: serif wordmark + tab strip folded into one bar
          so the workspace (esp. the Library CMS) gets back ~150px of height. */}
      <div className="settings-bar">
        <div className="settings-bar-inner">
          <span className="settings-mark display">Settings</span>
          <nav className="bar-tabs">
            {SETTINGS_TABS.map(item => (
              <Link key={item.id} className={`bar-tab ${activeTab === item.id ? "active" : ""}`} href={item.href}>
                {item.label}
                {item.id === "data-ai" && aiDirty && <span style={{ color: "var(--c-borderline, #b8860b)", marginLeft: 4 }}>●</span>}
              </Link>
            ))}
          </nav>
        </div>
      </div>

      <div className="view view--settings">
        {activeTab === "health-profile" && <HealthProfileTab />}
        {/* Documents: upload / paste / manual entry + processed-report list,
            folded out of the old top-nav "Documents" tab. */}
        {activeTab === "documents" && <UploadClient />}
        {/* Library nav lives once, full-width, above the CMS body (LibraryNav).
            Biomarkers · Treatments at the top; Medications | Vaccines | Supplements
            under Treatments. The flex column lets the (1- or 2-row) nav take its
            height and the two-pane bodies flex to fill the rest. */}
        {activeTab === "library" && (
          <div style={{ display: "flex", flexDirection: "column", height: "calc(100vh - 168px)" }}>
            <LibraryNav section={librarySection} />
            {librarySection === "biomarkers" ? <BiomarkerLibraryCMS />
              : librarySection === "treatments" ? <DrugLibraryCMS />
              : librarySection === "nutrition" ? <NutritionLibraryCMS />
              : librarySection === "procedures" ? <ProcedureLibraryCMS />
              : <VaccineLibraryCMS />}
          </div>
        )}
        {/* Data & recovery + AI prompts + Traces share one tab via a URL-driven sub-nav.
            Each sub-view keeps its existing layout. */}
        {activeTab === "data-ai" && (
          <>
            <div className="cms-subtabs">
              {DATA_AI_SECTIONS.map(s => (
                <Link
                  key={s.id}
                  className={`cms-subtab ${dataAiSection === s.id ? "active" : ""}`}
                  href={`/settings/data-ai/${s.id}`}
                >
                  {s.label}
                  {s.id === "ai" && aiDirty && <span style={{ color: "var(--c-borderline, #b8860b)", marginLeft: 4 }}>●</span>}
                </Link>
              ))}
            </div>
            {dataAiSection === "data" && <DataTab />}
            {dataAiSection === "ai" && <AISettingsTab onDirtyChange={setAiDirty} />}
            {dataAiSection === "traces" && <TracesTab />}
          </>
        )}
      </div>
    </>
  );
}

function fmt(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface BackupFile {
  name: string;
  sizeBytes: number;
  createdAt: string;
}

function DataTab() {
  const [backups, setBackups]   = useState<BackupFile[]>([]);
  const [loading, setLoading]   = useState(true);
  const [backing, setBacking]   = useState(false);
  const [message, setMessage]   = useState("");

  function loadBackups() {
    setLoading(true);
    fetch("/api/backup")
      .then(r => r.json())
      .then((d: { backups: BackupFile[] }) => { setBackups(d.backups); })
      .catch(() => setBackups([]))
      .finally(() => setLoading(false));
  }

  useEffect(() => { loadBackups(); }, []);

  async function backupNow() {
    setBacking(true);
    setMessage("");
    try {
      const res  = await fetch("/api/backup", { method: "POST" });
      const data = await res.json() as { file: string; sizeBytes: number };
      setMessage(`✓ Backup saved: ${data.file} (${fmt(data.sizeBytes)})`);
      loadBackups();
    } catch {
      setMessage("Backup failed — check the console.");
    } finally {
      setBacking(false);
    }
  }

  const latest = backups[0];

  return (
    <div style={{ maxWidth: 680 }}>
      {/* Stats row */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 14, marginBottom: 28 }}>
        {[
          { label: "Last backup", value: latest ? new Date(latest.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "Never" },
          { label: "Backups stored", value: loading ? "…" : String(backups.length) },
          { label: "Latest size", value: latest ? fmt(latest.sizeBytes) : "—" },
        ].map(s => (
          <div key={s.label} className="card" style={{ padding: "16px 20px" }}>
            <div className="label" style={{ marginBottom: 6 }}>{s.label}</div>
            <div className="num" style={{ fontSize: 22 }}>{s.value}</div>
          </div>
        ))}
      </div>

      {/* Actions */}
      <div style={{ display: "flex", gap: 12, marginBottom: 20, flexWrap: "wrap", alignItems: "center" }}>
        <button className="pill-btn" onClick={backupNow} disabled={backing}>
          {backing ? "Backing up…" : "Backup now"}
        </button>
        <a className="pill-btn ghost" href="/api/export" download>
          Export all data as JSON
        </a>
        <a className="pill-btn ghost" href="/admin/biomarkers">
          Review new biomarkers
        </a>
        {message && <span style={{ fontSize: 13, color: "var(--c-optimal)" }}>{message}</span>}
      </div>

      <p style={{ fontSize: 13, color: "var(--ink-3)", marginBottom: 24, lineHeight: 1.6 }}>
        Monthly backups are created automatically on startup and kept for 2 years (<code>data/backups/</code>).
        Manual backups are timestamped and stored in the same folder.
        The JSON export contains every table — use it to migrate to another system.
      </p>

      {/* Backup list */}
      {!loading && backups.length > 0 && (
        <div className="card flush">
          <table className="history-table">
            <thead>
              <tr>
                <th style={{ paddingLeft: 20 }}>File</th>
                <th>Created</th>
                <th style={{ textAlign: "right", paddingRight: 20 }}>Size</th>
              </tr>
            </thead>
            <tbody>
              {backups.map(b => (
                <tr key={b.name}>
                  <td style={{ paddingLeft: 20 }}>
                    <code style={{ fontSize: 12 }}>{b.name}</code>
                  </td>
                  <td style={{ color: "var(--ink-3)", fontSize: 13 }}>
                    {new Date(b.createdAt).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" })}
                  </td>
                  <td className="num" style={{ textAlign: "right", paddingRight: 20, color: "var(--ink-3)" }}>
                    {fmt(b.sizeBytes)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!loading && backups.length === 0 && (
        <p style={{ color: "var(--ink-4)", fontSize: 14 }}>No backups yet. Click "Backup now" to create one, or restart the app to trigger the automatic monthly backup.</p>
      )}
    </div>
  );
}

