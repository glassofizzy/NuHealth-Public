import { getReports } from "@/lib/db";
import InsightsPanel from "@/components/InsightsPanel";
import InsightsViewNav from "@/components/ui/InsightsViewNav";

export const dynamic = "force-dynamic";

export default function InsightsPage() {
  const latestReportId = getReports()[0]?.id ?? null;

  return (
    <div className="view">
      <div className="page-head">
        <div>
          <h1 className="display page-title">Insights</h1>
          <p className="page-sub">AI-generated clinical pattern analysis of your latest results.</p>
        </div>
        <InsightsViewNav />
      </div>

      {latestReportId && (
        <div style={{ marginBottom: 24 }}>
          <InsightsPanel reportId={latestReportId} />
        </div>
      )}
    </div>
  );
}
