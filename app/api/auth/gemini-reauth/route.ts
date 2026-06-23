import { spawn } from "child_process";
import { NextResponse } from "next/server";
import { resetGeminiClient } from "@/lib/aiProvider";

/**
 * POST /api/auth/gemini-reauth
 *
 * Spawns `gcloud auth application-default login`, which opens the user's browser
 * for Google OAuth and exits 0 on success. Clears the cached Gemini SDK client
 * so the next callLLM() picks up fresh ADC credentials.
 *
 * Safe for local dev — no timeout constraint. The HTTP request waits for the
 * browser flow to complete (typically 30–120 s).
 */
export async function POST() {
  try {
    await new Promise<void>((resolve, reject) => {
      const proc = spawn("gcloud", ["auth", "application-default", "login"], {
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stderr = "";
      proc.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });

      proc.on("close", (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`gcloud exited with code ${code}${stderr ? ": " + stderr.trim() : ""}`));
        }
      });

      proc.on("error", (err) => {
        reject(new Error(`Could not start gcloud: ${err.message}. Is the Google Cloud SDK installed?`));
      });
    });

    // Clear the cached Vertex AI client so fresh ADC credentials are loaded next call
    resetGeminiClient();

    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "gcloud auth failed" },
      { status: 500 }
    );
  }
}
