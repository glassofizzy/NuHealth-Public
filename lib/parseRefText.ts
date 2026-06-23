export interface DirectionalRange {
  bound: number;
  side: "min" | "max";
  inclusive: boolean;
}

/**
 * Parses a directional reference range string into a structured bound.
 * Returns null for two-sided or unrecognisable strings.
 *
 * "<20"   → { bound: 20,  side: "max", inclusive: false }
 * "≤29"   → { bound: 29,  side: "max", inclusive: true  }
 * ">40"   → { bound: 40,  side: "min", inclusive: false }
 * "≥30"   → { bound: 30,  side: "min", inclusive: true  }
 * "3.5-5" → null  (two-sided, not directional)
 */
export function parseDirectionalRange(text: string): DirectionalRange | null {
  const m = text.trim().match(/^([<>≤≥])\s*([\d.]+)/);
  if (!m) return null;
  const bound = parseFloat(m[2]);
  if (isNaN(bound)) return null;
  switch (m[1]) {
    case "<":  return { bound, side: "max", inclusive: false };
    case "≤": return { bound, side: "max", inclusive: true  };
    case ">":  return { bound, side: "min", inclusive: false };
    case "≥": return { bound, side: "min", inclusive: true  };
    default:   return null;
  }
}
