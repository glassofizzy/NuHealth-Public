import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import fs from "fs";
import path from "path";

const BACKUP_DIR = path.join(process.cwd(), "data", "backups");

export async function GET() {
  if (!fs.existsSync(BACKUP_DIR)) return NextResponse.json({ backups: [] });

  const backups = fs.readdirSync(BACKUP_DIR)
    .filter(f => f.endsWith(".db"))
    .sort()
    .reverse()
    .map(f => {
      const stat = fs.statSync(path.join(BACKUP_DIR, f));
      return {
        name: f,
        sizeBytes: stat.size,
        createdAt: stat.birthtime.toISOString(),
      };
    });

  return NextResponse.json({ backups, dir: BACKUP_DIR });
}

export async function POST() {
  const db = getDb();
  fs.mkdirSync(BACKUP_DIR, { recursive: true });

  const ts   = new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-");
  const dest = path.join(BACKUP_DIR, `manual-${ts}.db`);

  await db.backup(dest);
  const stat = fs.statSync(dest);

  return NextResponse.json({
    ok: true,
    file: path.basename(dest),
    sizeBytes: stat.size,
  });
}
