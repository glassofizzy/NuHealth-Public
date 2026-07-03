import { Suspense } from "react";
import { getIvfCycles } from "@/lib/db";
import IvfClient from "./IvfClient";

export const metadata = { title: "IVF — NüHealth" };

export default function IvfPage() {
  const cycles = getIvfCycles();
  return (
    <Suspense>
      <IvfClient initialCycles={cycles} />
    </Suspense>
  );
}
