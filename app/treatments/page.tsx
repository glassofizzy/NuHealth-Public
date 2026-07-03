import { getUserProfile } from "@/lib/db";
import TreatmentsClient from "./TreatmentsClient";

export default function TreatmentsPage() {
  const profile = getUserProfile();
  return <TreatmentsClient profile={profile} />;
}
