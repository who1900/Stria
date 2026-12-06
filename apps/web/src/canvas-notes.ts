import type { CanvasNote } from '../../../packages/core/types';

type Color = NonNullable<CanvasNote['color']>;
export const stripe: Record<Color, string> = {
  Gold: '#d8a343',
  Blue: '#6996ee',
  Mint: '#39b493',
  Violet: '#a282e8',
  Rose: '#e36d89',
};
export const noteColor = (note: Pick<CanvasNote, 'kind' | 'color'>): Color =>
  note.color ??
  ({ Observation: 'Gold', 'Model estimate': 'Blue', Hypothesis: 'Violet' } as const)[note.kind];

type Box = Pick<CanvasNote, 'x' | 'y' | 'width' | 'height'>;
export const noteSize = (width: number, height: number) => ({
  width: Math.max(140, Math.min(1200, Math.round(width))),
  height: Math.max(70, Math.min(1400, Math.round(height))),
});

// Sample a bounded grid even when the entire investigation is zoomed out.
export function placeNote(view: Box, occupied: Box[], target?: { x: number; y: number }): Box {
  const width = 256,
    height = 144;
  const dx = Math.max(0, view.width - width),
    dy = Math.max(0, view.height - height);
  const desired = target ?? { x: view.x + dx * 0.6, y: view.y + dy * 0.35 };
  const start = {
    x: Math.max(view.x, Math.min(view.x + dx, desired.x)),
    y: Math.max(view.y, Math.min(view.y + dy, desired.y)),
  };
  const candidates = [start];
  for (let i = 0; i <= 12; i++)
    for (let j = 0; j <= 10; j++)
      candidates.push({ x: view.x + (dx * i) / 12, y: view.y + (dy * j) / 10 });
  const distance = (p: typeof start) => Math.hypot(p.x - start.x, p.y - start.y);
  const free = candidates
    .sort((a, b) => distance(a) - distance(b))
    .find((p) =>
      occupied.every(
        (n) =>
          p.x + width + 14 <= n.x ||
          p.y + height + 14 <= n.y ||
          n.x + n.width + 14 <= p.x ||
          n.y + n.height + 14 <= p.y,
      ),
    );
  // If the viewport is full, leave existing evidence unobscured and pan to the new note.
  return {
    width,
    height,
    ...(free ?? {
      x: occupied.reduce((right, n) => Math.max(right, n.x + n.width + 16), start.x),
      y: start.y,
    }),
  };
}
