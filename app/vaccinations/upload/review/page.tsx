import { redirect } from "next/navigation";

export default async function VaccinationsReviewRedirect({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    if (typeof v === "string") qs.set(k, v);
    else if (Array.isArray(v)) v.forEach(x => qs.append(k, x));
  }
  const suffix = qs.toString();
  redirect(`/treatments/immunizations/upload/review${suffix ? `?${suffix}` : ""}`);
}
