import { OpeningMap } from './OpeningMap';
import type { CaseOpening } from '../../../packages/core/case-opening';
export { readJournal } from './evidence-journal';
import './case-opening.css';

export type OpeningState = { id: string; preview?: CaseOpening; loaded: number; error?: string };
export function OpeningCase({
  state,
  back,
  retry,
  onChoose,
  onDismissChoice,
}: {
  state: OpeningState;
  back?: () => void;
  retry: () => void;
  onChoose?: (eventId: string) => void;
  onDismissChoice?: () => void;
}) {
  const { preview, loaded, error } = state;
  return (
    <main className="opening-case">
      <header className="opening-case-head">
        <h1>{preview?.title || 'Opening investigation…'}</h1>
        {back && (
          <button className="link" onClick={back}>
            Return to open map
          </button>
        )}
      </header>
      {!!preview?.movements.length && (
        <OpeningMap preview={preview} onChoose={onChoose} onDismissChoice={onDismissChoice} />
      )}
      <footer className="opening-load">
        {error ? (
          <div role="alert">
            <span>{error}</span>
            <button className="secondary" onClick={retry}>
              Retry loading
            </button>
          </div>
        ) : preview ? (
          <>
            <span>
              {loaded === preview.total ? 'Opening full map' : 'Loading history'} ·{' '}
              {loaded.toLocaleString()} / {preview.total.toLocaleString()} transactions
            </span>
            <progress
              aria-label="Evidence downloaded"
              value={loaded}
              max={Math.max(1, preview.total)}
            />
          </>
        ) : (
          <span role="status">Retrieving saved map…</span>
        )}
      </footer>
    </main>
  );
}
