export type IconName =
  | 'traffic'
  | 'aircraft'
  | 'resources'
  | 'timeline'
  | 'view'
  | 'fullscreen'
  | 'close'
  | 'play'
  | 'pause'
  | 'reset';
const paths: Record<Exclude<IconName, 'play'>, string> = {
  traffic: 'M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1',
  aircraft: 'm12 3 2 7 7 4v2l-7-2v5l2 2H8l2-2v-5l-7 2v-2l7-4 2-7Z',
  resources: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  timeline: 'M12 8v5l3 2M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9Z',
  view: 'm3 7 9-4 9 4-9 4-9-4Zm0 5 9 4 9-4M3 17l9 4 9-4',
  fullscreen: 'M8 3H3v5M16 3h5v5M21 16v5h-5M3 16v5h5',
  close: 'm6 6 12 12M6 18 18 6',
  pause: 'M8 5v14M16 5v14',
  reset: 'M4 9a8 8 0 1 1 0 6M4 4v5h5',
};
export function Icon({ name }: { name: IconName }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {name === 'play' ? (
        <path d="m9 5 11 7-11 7Z" fill="currentColor" stroke="none" />
      ) : (
        <path d={paths[name]} />
      )}
    </svg>
  );
}
