"use client";
import { useState } from "react";

/** Collapsible drawer section (design_handoff TxAcc — reuses the .vax-acc* CSS). */
export function Accordion({ title, defaultOpen = false, children }: {
  title: string; defaultOpen?: boolean; children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`vax-acc ${open ? "open" : ""}`}>
      <button className="vax-acc-head" onClick={() => setOpen(o => !o)} aria-expanded={open}>
        <span>{title}</span>
        <span className="vax-acc-chevron" aria-hidden>{open ? "−" : "+"}</span>
      </button>
      {open && <div className="vax-acc-body">{children}</div>}
    </div>
  );
}
