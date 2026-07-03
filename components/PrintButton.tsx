"use client";

export default function PrintButton() {
  return (
    <button className="pill-btn no-print" onClick={() => window.print()} style={{ fontSize: 12 }}>
      Print / Save PDF
    </button>
  );
}
