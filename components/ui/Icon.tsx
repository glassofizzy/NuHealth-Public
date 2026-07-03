import React from "react";

// Monochrome, single-color UI icons. Color is inherited from the parent via
// `currentColor`, so these never introduce a second hue — keeping the icon set
// line + monocolor across the app. Add new icons here rather than reaching for
// colored emoji glyphs (✏️, 🗑, …) inside buttons.

type IconName = "edit" | "trash";

interface Props {
  name: IconName;
  size?: number;
  style?: React.CSSProperties;
}

export default function Icon({ name, size = 14, style }: Props) {
  const common = {
    width: size,
    height: size,
    style: { display: "inline-block", verticalAlign: "middle", flexShrink: 0, ...style },
    "aria-hidden": true,
  } as const;

  switch (name) {
    // Pencil-in-frame edit icon (same composition as anatomy-20/svg/edit.svg),
    // redrawn as a single-weight stroke so it is stroke-identical to `trash`:
    // identical viewBox scale (96), strokeWidth (5) and round caps/joins.
    case "edit":
      return (
        <svg
          {...common}
          viewBox="0 0 96 96"
          fill="none"
          stroke="currentColor"
          strokeWidth={5}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M48 12H20a8 8 0 0 0-8 8v56a8 8 0 0 0 8 8h56a8 8 0 0 0 8-8V48" />
          <path d="M73.5 10.5a4 4 0 0 1 12 12l-36.052 36.056a8 8 0 0 1-3.412 2.02l-11.492 3.36a2 2 0 0 1-2.48-2.48l3.36-11.492a8 8 0 0 1 2.024-3.408z" />
        </svg>
      );
    // Source: TO DELETE GITIGNORE/anatomy-20/svg/trash.svg — line trash, recolored
    // to currentColor.
    case "trash":
      return (
        <svg
          {...common}
          viewBox="0 0 96 96"
          fill="none"
          stroke="currentColor"
          strokeWidth={5}
          strokeLinecap="round"
        >
          <path d="M82 18.4545H14M58.5517 18.4545V14.9091C58.5517 11.6456 55.9272 9 52.6897 9H43.3103C40.0728 9 37.4483 11.6456 37.4483 14.9091V18.4545M48.4188 74V33.8182M37.867 74L34.3498 33.8182M58.9705 74L62.4877 33.8182M19.1084 18.4545H76.5567L71.0911 81.6045C70.8269 84.6573 68.2913 87 65.2512 87H30.4139C27.3738 87 24.8382 84.6573 24.574 81.6045L19.1084 18.4545Z" />
        </svg>
      );
  }
}
