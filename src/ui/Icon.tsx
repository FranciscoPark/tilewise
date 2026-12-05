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
};

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {PATHS[name]}
    </svg>
  );
}
