import { redirect } from "next/navigation";

// "Documents" was folded out of the top nav into Settings → Documents.
// /upload is kept as a transparent alias so existing links (dashboard CTA,
// trend-detail empty state, nav pill, settings aliases) keep working.
// The upload/review sub-flow still lives at /upload/review.
export default function UploadPage() {
  redirect("/settings/documents");
}
