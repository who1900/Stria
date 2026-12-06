import type { Snapshot } from '../../../packages/core/types';
import { noteColor, stripe } from './canvas-notes';

// Isolate the printable graph from the fixed-height application shell.
export function printBoard(canvas: HTMLElement, snapshot: Snapshot) {
  const graph = canvas.querySelector<HTMLElement>('.react-flow');
  if (!graph) return;
  document.querySelector('#printed-investigation')?.remove();
  const sheet = document.createElement('article');
  sheet.id = 'printed-investigation';
  const heading = document.createElement('h1');
  heading.textContent = snapshot.title;
  sheet.append(heading);
  const figure = document.createElement('div');
  figure.className = 'print-figure';
  sheet.append(figure);
  const clone = graph.cloneNode(true) as HTMLElement;
  clone
    .querySelectorAll(
      '.board-pop,.transfer-pointer,.board-tools,.board-print,.print-notes,.react-flow__controls,.react-flow__panel,.node-expand,.react-flow__resize-control,.paper-note button,.note-size,.note-grip svg,.largest-key,.canvas-stamp',
    )
    .forEach((el) => el.remove());
  // Arrow markers in the print copy must resolve inside its own visible SVG.
  for (const marker of clone.querySelectorAll('marker[id]')) {
    const old = marker.id;
    marker.id = 'print-' + old;
    for (const edge of clone.querySelectorAll('[marker-end],[marker-start]')) {
      for (const attribute of ['marker-end', 'marker-start']) {
        if (edge.getAttribute(attribute) === 'url(#' + old + ')')
          edge.setAttribute(attribute, 'url(#' + marker.id + ')');
      }
    }
  }
  figure.append(clone);
  const { width, height } = graph.getBoundingClientRect();
  const scale = Math.min(1044 / width, 590 / height);
  Object.assign(clone.style, {
    width: width + 'px',
    height: height + 'px',
    position: 'absolute',
    left: '50%',
    top: '50%',
    transform: 'translate(-50%,-50%) scale(' + scale + ')',
  });
  const stamp = document.createElement('footer');
  stamp.textContent =
    'Stria · ' +
    new Date(snapshot.savedAt ?? snapshot.createdAt).toISOString().replace('T', ' ').slice(0, 19) +
    ' UTC';
  sheet.append(stamp);
  const notes = snapshot.view.canvasNotes ?? [];
  for (const note of [
    ...notes,
    ...snapshot.comments.filter((c) => !notes.some((n) => n.commentId === c.id)),
  ]) {
    const block = document.createElement('section'),
      kind = document.createElement('strong'),
      body = document.createElement('p');
    kind.textContent = note.kind ?? 'Observation';
    if ('width' in note) {
      block.style.borderLeft = '4px solid ' + stripe[noteColor(note)];
      block.style.paddingLeft = '12px';
    }
    body.textContent = note.text;
    block.append(kind, body);
    sheet.append(block);
  }
  document.body.append(sheet);
  window.addEventListener('afterprint', () => sheet.remove(), { once: true });
  window.print();
}
