import { redirect } from "next/navigation";

// Vaccines live in the Treatments list (Immunizations category). Kept as a redirect so
// old links / bookmarks (and the former top-nav tab) still resolve.
export default function VaccinationsRedirect() {
  redirect("/treatments");
}
