import HealthChaptersClient from "../HealthChaptersClient";

export default async function ChapterDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <HealthChaptersClient initialDetailId={id} />;
}
