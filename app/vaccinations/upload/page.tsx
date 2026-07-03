import { redirect } from "next/navigation";

export default function VaccinationsUploadRedirect() {
  redirect("/treatments/immunizations/upload");
}
