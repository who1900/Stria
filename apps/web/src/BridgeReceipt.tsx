import { api } from './api';
import { useState } from 'react';
import { bridgeDestination } from '../../../packages/core/entities';
import { type Action } from '../../../packages/core/types';

export function BridgeReceipt({ action, traceId }: { action: Action; traceId: string }) {
  const [result, setResult] = useState<{ source: string; hash: string; amount: string | null }>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  return (
    <div>
      <button
        className="secondary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError('');
          setResult(undefined);
          try {
            setResult(
              await api(
                '/traces/' + traceId + '/bridge-receipt?action=' + encodeURIComponent(action.id),
              ),
            );
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? 'Checking…' : 'Check destination with deBridge'}
      </button>
      {error && <p role="alert">{error}</p>}
      {result && (
        <div>
          <p>
            {result.hash
              ? 'Fulfillment reported by deBridge' + (result.amount ? ' · ' + result.amount : '')
              : 'No destination transaction reported yet.'}
          </p>
          {result.hash && (
            <p className="hash" style={{ overflowWrap: 'anywhere' }}>
              {bridgeDestination(action).id === '1' && /^0x[0-9a-f]{64}$/i.test(result.hash) ? (
                <a href={'https://etherscan.io/tx/' + result.hash} target="_blank" rel="noreferrer">
                  {result.hash} ↗
                </a>
              ) : (
                result.hash
              )}
            </p>
          )}
          <a href={result.source} target="_blank" rel="noreferrer">
            deBridge order record ↗
          </a>
        </div>
      )}
    </div>
  );
}
