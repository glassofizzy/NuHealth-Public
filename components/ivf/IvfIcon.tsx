"use client";

// Monochrome outlined medical icons — clean line art, 1.5px stroke
// Copied verbatim from IVF Claude Design UIUX/ivf-app.jsx Icon component

type IconName =
  | "syringe"
  | "dna"
  | "clipboard"
  | "check"
  | "checkCircle"
  | "circleFilled"
  | "chart"
  | "droplet"
  | "lightbulb"
  | "pills"
  | "flask"
  | "pencil"
  | "x"
  | "x-circle";

interface Props {
  name: IconName;
  size?: number;
  style?: React.CSSProperties;
}

const stroke = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: "1.5",
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

export default function IvfIcon({ name, size = 16, style = {} }: Props) {
  const paths: Record<IconName, React.ReactNode> = {
    syringe: (
      <g {...stroke}>
        <line x1="3" y1="21" x2="6" y2="18" />
        <path d="M6 18l10-10" />
        <path d="M11 7l6 6" />
        <rect x="13" y="2.5" width="6" height="9" rx="0.5" transform="rotate(45 16 7)" />
        <line x1="13" y1="9" x2="15" y2="11" />
        <line x1="14.5" y1="7.5" x2="16.5" y2="9.5" />
        <line x1="16" y1="6" x2="18" y2="8" />
        <line x1="18.5" y1="3.5" x2="20.5" y2="5.5" />
      </g>
    ),
    dna: (
      <g {...stroke}>
        <path d="M7 3c0 4 10 6 10 9s-10 5-10 9" />
        <path d="M17 3c0 4-10 6-10 9s10 5 10 9" />
        <line x1="8.5" y1="6" x2="15.5" y2="6" />
        <line x1="9.5" y1="9" x2="14.5" y2="9" />
        <line x1="9.5" y1="15" x2="14.5" y2="15" />
        <line x1="8.5" y1="18" x2="15.5" y2="18" />
      </g>
    ),
    clipboard: (
      <g {...stroke}>
        <rect x="5" y="5" width="14" height="16" rx="1.5" />
        <rect x="8.5" y="2.5" width="7" height="4" rx="1" />
        <line x1="9" y1="11" x2="15" y2="11" />
        <line x1="9" y1="14" x2="15" y2="14" />
        <line x1="9" y1="17" x2="13" y2="17" />
      </g>
    ),
    check: (
      <g {...stroke} strokeWidth="2">
        <polyline points="5 12.5 10 17 19 7.5" />
      </g>
    ),
    checkCircle: (
      <g {...stroke}>
        <circle cx="12" cy="12" r="9" />
        <polyline points="7.5 12 10.5 15 16.5 9" />
      </g>
    ),
    circleFilled: <circle cx="12" cy="12" r="5" fill="currentColor" />,
    chart: (
      <g {...stroke}>
        <polyline points="3 20 3 4" />
        <line x1="3" y1="20" x2="21" y2="20" />
        <rect x="6" y="13" width="3" height="6" />
        <rect x="11" y="8" width="3" height="11" />
        <rect x="16" y="11" width="3" height="8" />
      </g>
    ),
    droplet: (
      <g {...stroke}>
        <path d="M12 3.5C12 3.5 6 10 6 14a6 6 0 0012 0c0-4-6-10.5-6-10.5z" />
      </g>
    ),
    lightbulb: (
      <g {...stroke}>
        <path d="M9 18h6" />
        <path d="M10 21h4" />
        <path d="M9 15.5c-2-1.5-3-3.5-3-5.5a6 6 0 0112 0c0 2-1 4-3 5.5v2.5H9v-2.5z" />
      </g>
    ),
    pills: (
      <g {...stroke}>
        <rect x="3" y="8" width="11" height="6" rx="3" transform="rotate(-25 8.5 11)" />
        <line x1="7" y1="11.5" x2="11" y2="9.5" transform="rotate(-25 8.5 11)" />
        <circle cx="16" cy="16" r="4.5" />
      </g>
    ),
    flask: (
      <g {...stroke}>
        <path d="M9 3v6L5 19a2 2 0 002 2h10a2 2 0 002-2L15 9V3" />
        <line x1="8" y1="3" x2="16" y2="3" />
        <line x1="6.5" y1="14" x2="17.5" y2="14" />
      </g>
    ),
    pencil: (
      <g {...stroke}>
        <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" />
        <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" />
      </g>
    ),
    x: (
      <g {...stroke} strokeWidth="2">
        <line x1="18" y1="6" x2="6" y2="18" />
        <line x1="6" y1="6" x2="18" y2="18" />
      </g>
    ),
    "x-circle": (
      <g {...stroke}>
        <circle cx="12" cy="12" r="9" />
        <line x1="15" y1="9" x2="9" y2="15" />
        <line x1="9" y1="9" x2="15" y2="15" />
      </g>
    ),
  };

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      style={{ display: "inline-block", verticalAlign: "middle", flexShrink: 0, ...style }}
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}
