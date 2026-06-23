import { NextRequest, NextResponse } from "next/server";
import {
  getInfectionEpisodes,
  createInfectionEpisode,
  CreateInfectionEpisodeInput,
} from "@/lib/db";

export async function GET() {
  return NextResponse.json(getInfectionEpisodes());
}

export async function POST(req: NextRequest) {
  const body = await req.json() as CreateInfectionEpisodeInput;

  if (!body.label || !body.start_date) {
    return NextResponse.json({ error: "label and start_date are required" }, { status: 400 });
  }
  if (!Array.isArray(body.sensitivities)) {
    return NextResponse.json({ error: "sensitivities must be an array" }, { status: 400 });
  }

  const valid = ["S", "I", "R"];
  for (const s of body.sensitivities) {
    if (!s.antibiotic || !valid.includes(s.sensitivity_class)) {
      return NextResponse.json(
        { error: `Invalid sensitivity entry: antibiotic and sensitivity_class (S/I/R) required` },
        { status: 400 }
      );
    }
  }

  const episode = createInfectionEpisode(body);
  return NextResponse.json(episode, { status: 201 });
}
