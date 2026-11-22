import { useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

const narrow = window.matchMedia('(max-width: 800px), (max-height: 500px) and (max-width: 980px)');
const listen = (change: () => void) => {
  narrow.addEventListener('change', change);
  return () => narrow.removeEventListener('change', change);
};
export const useCompactLayout = () => useSyncExternalStore(listen, () => narrow.matches);

// A missing host means desktop placement. A null host is a closed mobile panel.
export function CompactSlot({
  host,
  children,
}: {
  host?: HTMLElement | null;
  children: ReactNode;
}) {
  return host === undefined ? children : host && createPortal(children, host);
}
