import { useState } from 'react';
import { NodeResizer, type NodeProps } from '@xyflow/react';
import type { CanvasNote } from '../../../packages/core/types';
export function CanvasNoteNode({ data }: NodeProps) {
  const n = data.note as CanvasNote,
    resize = data.resize as ((width: number, height: number) => void) | undefined;
  return (
    <div className="paper-note" style={{ width: n.width, height: n.height }}>
      <NodeResizer
        isVisible={!!resize}
        minWidth={140}
        minHeight={70}
        maxWidth={1200}
        maxHeight={1400}
        onResizeEnd={(_, v) => resize?.(v.width, v.height)}
      />
      <small>{n.kind}</small>
      <p>{n.text}</p>
      {data.editable === true && (
        <button className="nodrag" onClick={data.edit as () => void}>
          Edit note
        </button>
      )}
    </div>
  );
}
export function NoteForm({
  note,
  save,
  close,
  remove,
}: {
  note: CanvasNote;
  save: (n: CanvasNote) => void;
  close: () => void;
  remove: () => void;
}) {
  const [text, T] = useState(note.text),
    [kind, K] = useState(note.kind);
  return (
    <div className="board-pop nodrag nopan" role="dialog" aria-label="Canvas note">
      <label>
        Canvas note
        <textarea autoFocus maxLength={4000} value={text} onChange={(e) => T(e.target.value)} />
      </label>
      <select value={kind} onChange={(e) => K(e.target.value as CanvasNote['kind'])}>
        {['Observation', 'Model estimate', 'Hypothesis'].map((x) => (
          <option key={x}>{x}</option>
        ))}
      </select>
      <div>
        <button onClick={() => save({ ...note, text: text.trim(), kind })} disabled={!text.trim()}>
          Save note
        </button>
        <button onClick={close}>Cancel</button>
        {note.text && <button onClick={remove}>Remove from canvas</button>}
      </div>
    </div>
  );
}
