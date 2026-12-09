const paths = {
  logo: 'M5 15V7a2 2 0 0 1 2-2h8M9 12V9h6m-3 10h7v-7m-8 4 8-8m-4 0h4v4',
  dashboard: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  search: 'm21 21-4.3-4.3M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z',
  profile: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2',
  jobs: 'M3 8h18v12H3zM8 8V4h8v4M3 13h18m-11 0v2h4v-2',
  applications: 'M7 5H4v16h16V5h-3M8 3h8v4H8zM8 12l2 2 4-4m-6 8h8',
  documents: 'M6 3h8l4 4v14H6zm7 0v5h5M9 12h6m-6 4h6',
  generated: 'M6 3h8l4 4v14H6zm7 0v5h5m-9 7 2 2 4-4',
  settings: 'M11 3h2l.5 2 1.6.9 2-.5 1.4 1.4-.5 2 .9 1.6 2 .5v2l-2 .5-.9 1.6.5 2-1.4 1.4-2-.5-1.6.9-.5 2h-2l-.5-2-1.6-.9-2 .5-1.4-1.4.5-2-.9-1.6-2-.5v-2l2-.5.9-1.6-.5-2 1.4-1.4 2 .5 1.6-.9L11 3zm4 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  more: 'M5 12h1m5.5 0h1m5.5 0h1',
  close: 'm6 6 12 12M18 6 6 18',
  day: 'M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z',
  night: 'M21 13.3A9 9 0 0 1 10.7 3a9 9 0 1 0 10.3 10.3Z',
  system: 'M3 4h18v13H3zm5 17h8m-4-4v4',
  next: 'm9 6 6 6-6 6',
  arrow: 'M4 12h15m-6-6 6 6-6 6',
  logout: 'M10 4H4v16h6m-1-8h12m-4-4 4 4-4 4',
  interview: 'M3 4h18v13h-8l-5 4v-4H3zm5 6h8m-8 3h5',
  attention: 'M12 3 2.4 20h19.2L12 3Zm0 6v5m0 3h.01',
} as const;

export type WorkspaceIconName = keyof typeof paths;

export function WorkspaceIcon({ name, className }: { name: WorkspaceIconName; className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className ?? 'size-5'}
    >
      <path d={paths[name]} />
    </svg>
  );
}
