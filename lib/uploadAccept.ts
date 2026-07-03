// Single source of truth for the file types every upload surface accepts.
//
// Every document/image upload surface MUST use this constant for its <input accept>
// and for any clipboard-paste type guard. Do not enumerate extensions inline — see the
// "Adding a document/image upload surface" contract in CLAUDE.md.
//
// PDFs + the common phone/scan image formats. HEIC/HEIF are converted to PNG server-side
// by scrubAndStore() before extraction, so they are safe to accept everywhere.
export const UPLOAD_ACCEPT = ".pdf,.jpg,.jpeg,.png,.heic,.heif";

/** True if a pasted/dropped clipboard item is an extractable document. */
export function isExtractableFileType(mime: string): boolean {
  return mime.startsWith("image/") || mime === "application/pdf";
}
