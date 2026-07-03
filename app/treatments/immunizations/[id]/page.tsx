import { redirect } from "next/navigation";

// S10c: the vaccine drawer now deep-links under /treatments/<vaxId>. Old
// /treatments/immunizations/<id> links redirect to the unified Treatments drawer route.
export default async function ImmunizationDetailRedirect({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/treatments/${encodeURIComponent(id)}`);
}
