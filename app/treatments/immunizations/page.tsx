import { redirect } from "next/navigation";

// S10c folded immunizations back into the Treatments list as a category. Kept as a
// redirect so the former segmented sub-view URL (and any bookmarks) still resolve.
export default function ImmunizationsRedirect() {
  redirect("/treatments");
}
