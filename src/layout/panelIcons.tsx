import type { SVGProps } from 'react';

const ICON_DEFAULTS = {
  width: 14,
  height: 14,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.65,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true as const,
};

/** Sidebar glyph: a panel with its left column marked. */
export function PanelLeftIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg {...ICON_DEFAULTS} {...props}>
      <rect width="18" height="18" x="3" y="3" rx="2.5" />
      <path d="M9 3v18" />
    </svg>
  );
}

/** Inspector glyph: a panel with its right column marked. */
export function PanelRightIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg {...ICON_DEFAULTS} {...props}>
      <rect width="18" height="18" x="3" y="3" rx="2.5" />
      <path d="M15 3v18" />
    </svg>
  );
}

/** Version history glyph: a rewind clock. */
export function HistoryIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg {...ICON_DEFAULTS} {...props}>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

/** Research Review glyph: a checked verification circle. */
export function ReadinessIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg {...ICON_DEFAULTS} {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="m8.5 12.2 2.3 2.3 4.8-5" />
    </svg>
  );
}

/** Methodology glyph: structured design & measurement sliders. */
export function MethodologyIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg {...ICON_DEFAULTS} {...props}>
      <line x1="4" y1="7" x2="20" y2="7" />
      <line x1="4" y1="12" x2="20" y2="12" />
      <line x1="4" y1="17" x2="20" y2="17" />
      <circle cx="9" cy="7" r="2" fill="rgb(var(--panel))" />
      <circle cx="15" cy="12" r="2" fill="rgb(var(--panel))" />
      <circle cx="10" cy="17" r="2" fill="rgb(var(--panel))" />
    </svg>
  );
}

/** Checks glyph: an open eye. */
export function ObservationsIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg {...ICON_DEFAULTS} {...props}>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

/** Source reader glyph: an open book. */
export function ReaderIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg {...ICON_DEFAULTS} {...props}>
      <path d="M2 4h7a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H2z" />
      <path d="M22 4h-7a3 3 0 0 0-3 3v13a2 2 0 0 1 2-2h8z" />
    </svg>
  );
}

/** Share / collaborators glyph. */
export function ShareIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg {...ICON_DEFAULTS} {...props}>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
}

/** Guide / help glyph. */
export function GuideIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg {...ICON_DEFAULTS} {...props}>
      <circle cx="12" cy="12" r="9.5" />
      <path d="M9.2 9a2.8 2.8 0 0 1 5.45 0.95c0 1.9-2.65 2.55-2.65 3.8" />
      <line x1="12" y1="17" x2="12.01" y2="17" />
    </svg>
  );
}

/** Research starting-point compass glyph. */
export function CompassIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg {...ICON_DEFAULTS} {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="m15.5 8.5-2 5-5 2 2-5z" />
    </svg>
  );
}

/** Document / page glyph. */
export function DocumentIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg {...ICON_DEFAULTS} {...props}>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6" />
    </svg>
  );
}

/** Trash / delete glyph. */
export function TrashIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg {...ICON_DEFAULTS} {...props}>
      <path d="M3 6h18" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    </svg>
  );
}

/** Sign out glyph. */
export function SignOutIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg {...ICON_DEFAULTS} {...props}>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <polyline points="16 17 21 12 16 7" />
      <line x1="21" y1="12" x2="9" y2="12" />
    </svg>
  );
}

/** Literature discovery glyph: search lens with plus. */
export function DiscoverIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg {...ICON_DEFAULTS} {...props}>
      <circle cx="11" cy="11" r="7" />
      <path d="m21 21-4.3-4.3" />
      <path d="M11 8v6M8 11h6" />
    </svg>
  );
}

/** Integrity glyph: a shield with a check mark. */
export function IntegrityIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg {...ICON_DEFAULTS} {...props}>
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

/** Export / download glyph. */
export function DownloadIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg {...ICON_DEFAULTS} {...props}>
      <path d="M12 3v12" />
      <path d="m7 10 5 5 5-5" />
      <path d="M20 21H4" />
    </svg>
  );
}

/** Canvas / research map glyph: connected ideas. */
export function CanvasIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg {...ICON_DEFAULTS} {...props}>
      <circle cx="6" cy="6" r="2.5" />
      <circle cx="18" cy="8" r="2.5" />
      <circle cx="12" cy="18" r="2.5" />
      <path d="m8.3 6.5 7.2 1" />
      <path d="M7.2 8.2 10.8 15.7" />
      <path d="m15.8 10.2-2.6 5.6" />
    </svg>
  );
}

/** Evidence library glyph: a book on a shelf. */
export function LibraryIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg {...ICON_DEFAULTS} {...props}>
      <path d="M4 19.5V5a2 2 0 0 1 2-2h12v16H6a2 2 0 0 0-2 2Z" />
      <path d="M4 19.5A2 2 0 0 1 6 17.5h12" />
    </svg>
  );
}

/** Data & analysis glyph: a bar chart. */
export function DataAnalysisIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg {...ICON_DEFAULTS} {...props}>
      <path d="M4 20V10" />
      <path d="M10 20V4" />
      <path d="M16 20v-7" />
      <path d="M3 20h18" />
    </svg>
  );
}

/** Settings glyph: a gear. */
export function SettingsIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg {...ICON_DEFAULTS} {...props}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1.08 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01A1.65 1.65 0 0 0 10 3.09V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </svg>
  );
}

/** Overflow glyph: three horizontal dots. */
export function MoreIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg {...ICON_DEFAULTS} {...props}>
      <circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none" />
    </svg>
  );
}
