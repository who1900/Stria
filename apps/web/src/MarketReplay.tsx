import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, ExternalLink } from 'lucide-react';
import type { MarketReplay as Series } from '../../../packages/core/market-replay';
import {
  formatAmount,
  short,
  type Action,
  type Event,
  type NormalizedTransaction,
  type Snapshot,
} from '../../../packages/core/types';
import { hasRaydium, raydiumPrograms } from '../../../packages/core/raydium';
import { follows, recipient } from '../../../packages/core/flow-analysis';
import { receiptOutflows, saleModels } from '../../../packages/core/sale-alerts';
import { api } from './api';
import { MarketChart, price, utc } from './MarketChart';
import './market-replay.css';

const amount = (e: Event, n = e.amount) =>
  formatAmount(n, e.asset.decimals, e.asset.decimals) + ' ' + e.asset.symbol;
const external = { target: '_blank', rel: 'noreferrer' } as const;

function useRecord<T>(url?: string) {
  const [result, setResult] = useState<{ url: string; data?: T; error?: string }>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    api<T>(url, { signal: controller.signal }).then(
      (data) => {
        if (!controller.signal.aborted) setResult({ url, data });
      },
      (error) => {
        if (!controller.signal.aborted) setResult({ url, error: error.message });
      },
    );
    return () => controller.abort();
  }, [url, attempt]);
  const current = result?.url === url ? result : undefined;
  return {
    data: current?.data,
    problem: current?.error && (
      <p role="alert">
        {current.error}{' '}
        <button
          className="link"
          onClick={() => {
            setResult(undefined);
            retry((n) => n + 1);
          }}
        >
          Retry
        </button>
      </p>
    ),
  };
}

type Navigation = {
  open: (event: Event) => void;
  follow?: (event: Event) => void;
  disabled?: boolean;
};
type Props = Navigation & {
  s: Snapshot;
  tx: NormalizedTransaction;
  selected?: Event;
  action?: Action;
  shareToken: string | null;
};
function EstimateDetails({ s, output, payment }: { s: Snapshot; output: Event; payment: Event }) {
  const [show, setShow] = useState(false);
  const context = useMemo(() => {
    if (!show || output.target !== payment.source || output.asset.id !== payment.asset.id) return;
    const opening = s.transactions
      .find((t) => t.signature === output.signature)
      ?.balances.find((b) => b.account === output.target && b.asset.id === output.asset.id)?.pre;
    const credits = s.transactions
      .filter((t) => !t.failed && t.slot >= output.slot && t.slot <= payment.slot)
      .flatMap((t) => t.events)
      .filter(
        (e) =>
          e.kind === 'transfer' &&
          e.target === output.target &&
          e.asset.id === output.asset.id &&
          follows(output, e) &&
          follows(e, payment),
      );
    return { opening, credits };
  }, [s.transactions, output, payment, show]);
  return (
    <details onToggle={(e) => setShow(e.currentTarget.open)}>
      <summary>How the estimates work</summary>
      {context?.opening !== undefined && (
        <p>Token account before the swap transaction: {amount(output, context.opening)}.</p>
      )}
      {!!context?.credits.length && (
        <p>
          Other credits seen before this payment:{' '}
          {context.credits.map((e) => (
            <a key={e.id} {...external} href={'https://solscan.io/tx/' + e.signature}>
              {amount(e)} ↗{' '}
            </a>
          ))}
        </p>
      )}
      <p>
        LIFO spends the newest funds first. FIFO spends the oldest first. Haircut splits each
        payment in proportion to the balance. These are alternative estimates and cannot be added
        together.
      </p>
    </details>
  );
}
function Proceeds({
  s,
  output,
  open,
  follow,
  disabled,
}: { s: Snapshot; output: Event } & Navigation) {
  const payments = useMemo(
    () => receiptOutflows(s, output).filter((p) => p.amounts.some((a) => BigInt(a) > 0n)),
    [s.transactions, s.coverage, s.days, output],
  );
  const [all, setAll] = useState(false);
  const venues = useMemo(() => {
    const names = new Map<string, string>();
    for (const tx of s.transactions)
      for (const action of tx.actions) {
        for (const id of action.swap?.input ?? []) names.set(id, action.protocol);
        if (action.poolSwap) names.set(action.poolSwap.input, action.protocol);
      }
    return names;
  }, [s.transactions]);
  const receiver = recipient(output);
  const checked = s.coverage.find((c) => c.afterOutput === output.id);
  const complete = s.coverage.find((c) => c.afterOutput === output.id && c.status === 'complete');
  return (
    <section className="mr-proceeds" aria-label="Where the pool output went">
      <header>
        <strong>Where it went</strong>
        <a href={'https://solscan.io/account/' + receiver} title={receiver} {...external}>
          From {short(receiver)} ↗
        </a>
      </header>
      {payments.length ? (
        <>
          {(all ? payments : payments.slice(0, 3)).map(({ event, amounts, reasons }) => (
            <article key={event.id}>
              {venues.has(event.id) && <small>Swap input · {venues.get(event.id)}</small>}
              <button
                className="mr-payment"
                title={'Inspect transfer to ' + recipient(event)}
                onClick={() => open(event)}
              >
                <strong>Sent {amount(event)}</strong>
                <ArrowRight size={13} />
                <span>{short(recipient(event))}</span>
              </button>
              <small>Estimated share from this swap</small>
              <dl className="mr-models" aria-label="Estimated share from this swap">
                {saleModels.map((model, i) => (
                  <div key={model}>
                    <dt>{model === 'HAIRCUT' ? 'Haircut' : model}</dt>
                    <dd>{amount(event, amounts[i])}</dd>
                  </div>
                ))}
              </dl>
              <EstimateDetails s={s} output={output} payment={event} />
              {reasons.map((reason) => (
                <small className="mr-warning" key={reason}>
                  {reason}
                </small>
              ))}
              <a
                {...external}
                href={'https://solscan.io/tx/' + event.signature}
                title={event.signature}
              >
                {event.time == null ? 'Slot ' + event.slot : utc(event.time) + ' UTC'} · Solscan ↗
              </a>
            </article>
          ))}
          {payments.length > 3 && (
            <button className="link" onClick={() => setAll(!all)}>
              {all ? 'Show fewer' : 'Show all ' + payments.length + ' transfers'}
            </button>
          )}
        </>
      ) : (
        <p>No onward payment could be attributed in the loaded history.</p>
      )}
      {checked && (
        <small>
          {checked.transactions.toLocaleString()} recipient transactions checked · {checked.reason}
          {complete && checked.cursor && <>. Full coverage through slot {complete.toSlot}.</>}
        </small>
      )}
      {follow && (
        <button className="secondary full" disabled={disabled} onClick={() => follow(output)}>
          {disabled
            ? 'Please wait…'
            : checked?.cursor
              ? 'Check next 25 transactions'
              : checked
                ? 'Refresh recipient history'
                : 'Check later transfers'}
        </button>
      )}
    </section>
  );
}
function Token({ event, caption }: { event: Event; caption: string }) {
  return (
    <div>
      <small>{caption}</small>
      <strong>{amount(event)}</strong>
      <a
        {...external}
        title={event.asset.mint}
        href={'https://solscan.io/token/' + event.asset.mint}
      >
        {short(event.asset.mint, 6)} ↗
      </a>
    </div>
  );
}
function Execution({
  url,
  tx,
  poolAction,
  s,
  open,
  follow,
  disabled,
}: { url: string; tx: NormalizedTransaction; poolAction: Action; s: Snapshot } & Navigation) {
  const swap = poolAction.poolSwap!;
  const input = tx.events.find((e) => e.id === swap.input),
    output = tx.events.find((e) => e.id === swap.output);
  const { data, problem } = useRecord<Series>(tx.time != null ? url : undefined);
  if (!input || !output || BigInt(input.amount) <= 0n || BigInt(output.amount) <= 0n)
    return <p>Exact swap amounts unavailable.</p>;
  const base = data?.baseMint === output.asset.mint ? output : input,
    quote = base === input ? output : input;
  const fill =
    Number(BigInt(quote.amount) * 10n ** BigInt(base.asset.decimals)) /
    Number(BigInt(base.amount) * 10n ** BigInt(quote.asset.decimals));
  const matches =
    data &&
    data.pool === swap.pool &&
    data.baseMint === base.asset.mint &&
    data.quoteMint === quote.asset.mint;
  return (
    <>
      <div className="mr-pair">
        <Token caption="Into pool" event={input} />
        <ArrowRight size={15} />
        <Token caption="Out of pool" event={output} />
      </div>
      <div className="mr-venue">
        <strong>{poolAction.protocol} · Pool</strong>
        <a {...external} href={'https://solscan.io/tx/' + tx.signature} title={tx.signature}>
          Instruction {poolAction.path} ↗
        </a>
      </div>
      <a
        className="mr-pool"
        {...external}
        href={'https://solscan.io/account/' + swap.pool}
        aria-label={'Pool ' + swap.pool}
      >
        <span>{swap.pool}</span>
        <ExternalLink size={13} />
      </a>
      {matches && tx.time != null ? (
        <MarketChart
          market={data}
          fill={fill}
          time={tx.time}
          base={base.asset.symbol}
          quote={quote.asset.symbol}
        />
      ) : (
        <>
          <div className="mr-rate">
            <strong>{price(fill)}</strong> {quote.asset.symbol} per {base.asset.symbol}
          </div>
          {tx.time != null && <small>{utc(tx.time)} UTC</small>}
          {tx.time == null ? (
            <p>Missing block time. Market comparison unavailable.</p>
          ) : (
            problem || (
              <p role="status">
                {data
                  ? 'Pool or mint mismatch. Market comparison unavailable.'
                  : 'Loading pool candles…'}
              </p>
            )
          )}
        </>
      )}
      <Proceeds s={s} output={output} open={open} follow={follow} disabled={disabled} />
    </>
  );
}
function nested(parent: Action, child: Action) {
  const [top, inner] = parent.path.split('.'),
    [outer, index] = child.path.split('.');
  return (
    top === outer &&
    index !== undefined &&
    (inner === undefined ||
      (parent.innerEnd !== undefined &&
        Number(index) > Number(inner) &&
        Number(index) < parent.innerEnd))
  );
}
export function MarketReplay({
  s,
  tx,
  selected,
  action,
  shareToken,
  open,
  follow,
  disabled,
}: Props) {
  const prefix = shareToken
    ? '/public/' + encodeURIComponent(shareToken)
    : '/traces/' + encodeURIComponent(s.id);
  const query =
    '?' + new URLSearchParams({ revision: String(s.revision), signature: tx.signature });
  const legacy = !tx.poolDecoderVersion && hasRaydium(tx);
  const { data, problem } = useRecord<{ actions: Action[] }>(
    legacy ? prefix + '/market-swaps' + query : undefined,
  );
  const [chosen, setChosen] = useState('');
  const pools = (data?.actions ?? tx.actions).filter((a) => a.poolSwap);
  const direct = selected
    ? pools.filter((a) => a.poolSwap!.input === selected.id || a.poolSwap!.output === selected.id)
    : [];
  const options = direct.length
    ? direct
    : pools.filter(
        (a) => action && (a.id === action.id || (action.kind === 'swap' && nested(action, a))),
      );
  const poolAction = options.find((a) => a.id === chosen) ?? options[0];
  if (tx.failed) return null;
  if (!poolAction) {
    if (!action || action.kind !== 'swap') return null;
    if (legacy && !data) return problem || <small>Checking pool instructions…</small>;
    return (
      <p className="fine-print">
        Market Replay · No exact supported pool and matching transfers for this instruction.
      </p>
    );
  }
  const router = tx.actions.find(
    (a) => a.kind === 'swap' && !raydiumPrograms.has(a.program) && nested(a, poolAction),
  );
  return (
    <section className="market-replay" aria-label="Market Replay">
      <header>
        <strong>Market Replay</strong>
        {router && <small>Via {router.protocol}</small>}
      </header>
      {options.length > 1 && (
        <select
          aria-label="Pool execution"
          value={poolAction.id}
          onChange={(e) => setChosen(e.target.value)}
        >
          {options.map((a) => (
            <option key={a.id} value={a.id}>
              {a.path} · {a.protocol} · {short(a.poolSwap!.pool)}
            </option>
          ))}
        </select>
      )}
      <Execution
        key={poolAction.id}
        s={s}
        tx={tx}
        poolAction={poolAction}
        url={prefix + '/market-replay' + query + '&actionId=' + encodeURIComponent(poolAction.id)}
        open={open}
        follow={follow}
        disabled={disabled}
      />
    </section>
  );
}
