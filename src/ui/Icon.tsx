/** Small line icons: one 24px grid, 2px round stroke, drawn in the text colour. Always decorative (aria-hidden). */
const PATHS = {
  pawn: (
    <>
      <circle cx="12" cy="6.5" r="3" />
      <path d="M9.5 10.5h5M10.2 10.5 9 17h6l-1.2-6.5M6.5 20.5h11v-1.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2z" />
    </>
  ),
  smile: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M8.5 14.5a4 4 0 0 0 7 0M9 9.5v.5M15 9.5v.5" />
    </>
  ),
  soundOn: <path d="M4 9.5h3l5-4v13l-5-4H4zM15.5 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11" />,
  soundOff: <path d="M4 9.5h3l5-4v13l-5-4H4zM16 9.5l5 5M21 9.5l-5 5" />,
  back: <path d="M19 12H5M11 6l-6 6 6 6" />,
  undo: <path d="M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />,
  list: <path d="M4 6h16M4 12h16M4 18h16" />,
  more: <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="3" />,
  bulb: <path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1 2V16h5.2v-.2c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z" />,
  /** A mortarboard: the tutorial. */
  cap: <path d="M2 9l10-5 10 5-10 5zM6 11v5c0 1.5 2.7 3 6 3s6-1.5 6-3v-5M22 9v6" />,
  /** A painter's palette: the colour theme. */
  palette: (
    <>
      <path d="M12 3a9 9 0 0 0 0 18c1.4 0 2-1 2-2 0-1.3-1-1.7-1-3 0-1.1.9-2 2-2h2.5a3.5 3.5 0 0 0 3.5-3.5C21 6.4 17 3 12 3z" />
      <path d="M7.5 11.5h.01M10 7.5h.01M15 7.5h.01" strokeWidth="3" />
    </>
  ),
  /** A figure with open arms: accessibility settings. */
  access: (
    <>
      <circle cx="12" cy="4.5" r="2" />
      <path d="M4.5 8.5 12 10l7.5-1.5M12 10v4.5M12 14.5l-3 6M12 14.5l3 6" />
    </>
  ),
  /** A keyboard: keyboard shortcuts. */
  keyboard: (
    <>
      <rect x="2.5" y="6" width="19" height="12" rx="2" />
      <path d="M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M8 14.5h8" />
    </>
  ),
  prev: <path d="M15 5l-7 7 7 7" />,
  next: <path d="M9 5l7 7-7 7" />,
  /** A pencil: practice (a sketch of your turn). */
  pencil: <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16zM13.5 6.5l4 4" />,
  /** Spectators. */
  eye: (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  /* Emotes (one per id in REACTIONS). */
  nice: <path d="M7 11v9H4v-9zM7 11l3.5-7a2 2 0 0 1 2.9 2.2L12.5 10H18a2 2 0 0 1 2 2.4l-1.3 6A2 2 0 0 1 16.7 20H7" />,
  wow: <path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z" />,
  oops: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M8 15.5c1.3-1 2.7-1 4 0s2.7 1 4 0M9 9.5v.5M15 9.5v.5" />
    </>
  ),
  thinking: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9.5a2.5 2.5 0 1 1 3.4 2.3c-.6.3-.9.8-.9 1.4v.3M12 16.8v.2" />
    </>
  ),
  hurry: <path d="M7 3.5h10M7 20.5h10M8.5 3.5c0 4 7 5 7 8.5s-7 4.5-7 8.5M15.5 3.5c0 4-7 5-7 8.5s7 4.5 7 8.5" />,
  thanks: <path d="M12 19.5s-7.5-4.5-7.5-10A4 4 0 0 1 12 7.3a4 4 0 0 1 7.5 2.2c0 5.5-7.5 10-7.5 10z" />,
  gg: <path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H5.5a3 3 0 0 0 2.8 4M16 6h2.5a3 3 0 0 1-2.8 4M12 13v4M8.5 20.5h7M10 17h4v3.5h-4z" />,
};

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {PATHS[name]}
    </svg>
  );
}
