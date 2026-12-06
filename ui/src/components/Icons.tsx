/* Line icons from ui/mock/index.html. */
const PATHS = {
  home: <path d="M4 11l8-6.5 8 6.5v8.5a.5.5 0 0 1-.5.5H14v-6h-4v6H4.5a.5.5 0 0 1-.5-.5z" />,
  activity: <path d="M5 6h14M5 12h14M5 18h9" />,
  approvals: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M8.5 12.2l2.4 2.4 4.6-4.8" />
    </>
  ),
  agents: (
    <>
      <circle cx="9" cy="9" r="3.2" />
      <path d="M3.5 19c.6-3 2.8-4.6 5.5-4.6s4.9 1.6 5.5 4.6" />
      <circle cx="17" cy="8.5" r="2.4" />
      <path d="M16.5 13.6c2.2.1 3.7 1.5 4.1 4" />
    </>
  ),
  prefs: (
    <>
      <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="10" cy="17" r="2" />
    </>
  ),
  copy: (
    <>
      <rect x="9" y="9" width="10.5" height="10.5" rx="2" />
      <path d="M5.5 14.5V6a1.5 1.5 0 0 1 1.5-1.5h8.5" />
    </>
  ),
  check: <path d="M5.5 12.5l4.2 4.2L18.5 8" />,
  chev: <path d="M9.5 6l6 6-6 6" />,
  back: <path d="M14.5 6l-6 6 6 6" />,
  x: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
};

export type IconName = keyof typeof PATHS;

export function Ic({ name, size = 18, width = 1.6 }: { name: IconName; size?: number; width?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={width}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  );
}

export function Logo({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 26 26" aria-hidden="true">
      <circle cx="13" cy="13" r="10.5" fill="none" stroke="#1b1915" strokeWidth="1.6" />
      <circle cx="13" cy="2.6" r="2.6" fill="#26503a" />
    </svg>
  );
}

export function Seal() {
  return (
    <svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true">
      <circle cx="15" cy="15" r="13" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="15" cy="15" r="9" fill="none" stroke="currentColor" strokeWidth="1" strokeDasharray="2 2.6" />
      <path d="M10.5 15.3l3 3 6-6.3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
