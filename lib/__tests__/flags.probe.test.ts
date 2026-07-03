import { describe, it, vi } from "vitest";
describe("flags probe", () => {
  it("dumps view status/end_date", async () => {
    process.env.TEST_DB_PATH = "/tmp/flags-probe.db";
    vi.resetModules();
    const { getTreatments } = await import("../treatmentDb");
    console.log(JSON.stringify(getTreatments().map(t => ({ l: t.label, s: t.status, e: t.end_date })), null, 0));
  });
});
