import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useReactFlow, type NodeProps } from '@xyflow/react';
import { Check, GripHorizontal, Pencil, X } from 'lucide-react';
import { noteColors, type CanvasNote, type Snapshot } from '../../../packages/core/types';
import { noteColor, noteSize, stripe } from './canvas-notes';
import './notes.css';

export type NoteTools = {
  add: (anchor?: string) => void;
  show: (n: CanvasNote) => void;
  place: (comment: Snapshot['comments'][number]) => void;
};
const arrows: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

export function CanvasNoteNode({ data }: NodeProps) {
  const n = data.note as CanvasNote,
    update = data.update as ((note: CanvasNote) => void) | undefined,
    rf = useReactFlow(),
    start = useRef<{ x: number; y: number; zoom: number } | null>(null),
    [draft, setDraft] = useState<ReturnType<typeof noteSize> | null>(null);
  const sizeAt = (x: number, y: number) => {
    const p = start.current!;
    return noteSize(n.width + (x - p.x) / p.zoom, n.height + (y - p.y) / p.zoom);
  };
  return (
    <div
      className="paper-note"
      style={{
        width: draft?.width ?? n.width,
        height: draft?.height ?? n.height,
        borderLeftColor: stripe[noteColor(n)],
      }}
    >
      <div className="paper-top">
        <span
          className="note-grip"
          tabIndex={update ? 0 : undefined}
          title={update ? 'Drag to move or use arrow keys' : undefined}
          onKeyDown={(e) => {
            if (!update || !arrows[e.key]) return;
            e.preventDefault();
            e.stopPropagation();
            const [x, y] = arrows[e.key];
            update({ ...n, x: n.x + x * 10, y: n.y + y * 10 });
          }}
        >
          {update && <GripHorizontal size={16} />} {n.kind}
        </span>
        {update && (
          <button
            className="nodrag"
            aria-label="Edit note"
            title="Edit note"
            onClick={data.edit as () => void}
          >
            <Pencil size={15} />
          </button>
        )}
      </div>
      <p className="nodrag nowheel nopan">{n.text}</p>
      {update && (
        <span
          className="note-size nodrag nopan"
          role="group"
          aria-label="Resize note with arrow keys"
          title="Drag to resize or use arrow keys"
          tabIndex={0}
          onKeyDown={(e) => {
            if (!arrows[e.key]) return;
            e.preventDefault();
            e.stopPropagation();
            const [w, h] = arrows[e.key];
            update({ ...n, ...noteSize(n.width + w * 10, n.height + h * 10) });
          }}
          onPointerDown={(e) => {
            if (!e.isPrimary || e.button !== 0) return;
            e.stopPropagation();
            e.currentTarget.setPointerCapture(e.pointerId);
            start.current = { x: e.clientX, y: e.clientY, zoom: rf.getZoom() };
          }}
          onPointerMove={(e) => {
            if (start.current && e.currentTarget.hasPointerCapture(e.pointerId))
              setDraft(sizeAt(e.clientX, e.clientY));
          }}
          onPointerUp={(e) => {
            if (start.current && e.currentTarget.hasPointerCapture(e.pointerId))
              update({ ...n, ...sizeAt(e.clientX, e.clientY) });
          }}
          onLostPointerCapture={() => {
            start.current = null;
            setDraft(null);
          }}
        />
      )}
    </div>
  );
}
export function NoteForm({
  note,
  attachment,
  save,
  close,
  remove,
}: {
  note: CanvasNote;
  attachment?: { id: string; label: string };
  save: (n: CanvasNote) => void;
  close: () => void;
  remove: () => void;
}) {
  const [text, setText] = useState(note.text),
    [kind, setKind] = useState(note.kind),
    [color, setColor] = useState(note.color),
    [target] = useState(attachment),
    [linked, setLinked] = useState(!!note.anchor),
    dialog = useRef<HTMLDialogElement>(null),
    activeColor = noteColor({ kind, color });
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    d.querySelector('textarea')?.focus();
    return () => d.close();
  }, []);
  return createPortal(
    <dialog
      ref={dialog}
      className="note-editor"
      aria-label="Canvas note"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="dialog-heading">
        <h2>{note.text ? 'Edit map note' : 'Add map note'}</h2>
        <button className="icon-button" aria-label="Close" onClick={close}>
          <X size={19} />
        </button>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim())
            save({
              ...note,
              text: text.trim(),
              kind,
              color,
              anchor: linked ? target?.id : undefined,
            });
        }}
      >
        {target && (
          <label className="note-attach">
            <input
              type="checkbox"
              checked={linked}
              disabled={!!note.commentId}
              onChange={(e) => setLinked(e.target.checked)}
            />{' '}
            Attach to {target.label}
          </label>
        )}
        <textarea
          aria-label="Note text"
          placeholder="What did you find?"
          maxLength={4000}
          value={text}
          style={{ borderLeftColor: stripe[activeColor] }}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter')
              e.currentTarget.form?.requestSubmit();
          }}
        />
        <div className="note-options">
          <select
            aria-label="Evidence type"
            value={kind}
            onChange={(e) => setKind(e.target.value as CanvasNote['kind'])}
          >
            {['Observation', 'Model estimate', 'Hypothesis'].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          <div role="group" aria-label="Note stripe color">
            {noteColors.map((c) => (
              <button
                key={c}
                type="button"
                title={c}
                aria-label={c}
                aria-pressed={activeColor === c}
                onClick={() => setColor(c)}
              >
                <span style={{ backgroundColor: stripe[c] }}>
                  {activeColor === c && <Check size={15} />}
                </span>
              </button>
            ))}
          </div>
        </div>
        <small>
          Drag the heading to move the note. Resize from the lower right. Find it again in Notes and
          labels.
        </small>
        <div className="note-actions">
          {note.text && (
            <button type="button" className="link" onClick={remove}>
              {note.commentId ? 'Remove from canvas' : 'Delete note'}
            </button>
          )}
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={!text.trim()}>
            Save note
          </button>
        </div>
      </form>
    </dialog>,
    document.body,
  );
}
