import { redirect } from "next/navigation";

// Deep-link to a specific vaccine drawer — now a drawer route under the Treatments list.
export default async function VaccinationDetailRedirect({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/treatments/${encodeURIComponent(id)}`);
}
