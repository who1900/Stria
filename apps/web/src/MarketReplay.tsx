import { TokenIcon } from './TokenIcon';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ExternalLink } from 'lucide-react';
import { marketMint, type MarketReplay as Series } from '../../../packages/core/market-replay';
import {
  formatAmount,
  instructionKey,
  short,
  type Action,
  type Event,
  type NormalizedTransaction,
  type Snapshot,
} from '../../../packages/core/types';
import { reviewRoute } from '../../../packages/core/market-review';
import { refundSchema } from '../../../packages/core/closure-evidence';
import { needsPoolSwaps } from '../../../packages/core/pool-swaps';
import { isOrderBook } from '../../../packages/core/other-markets';
import {
  marketRoutes,
  jupiterComparison,
  executionAmounts,
  nonPoolReasons,
  type MarketLeg,
  type MarketRoute,
} from '../../../packages/core/market-route';
import { venueName, missingMarketInstructions } from './market-map';
import { historyAddress, marketFocus } from '../../../packages/core/market-focus';
import { follows, recipient } from '../../../packages/core/flow-analysis';
import { receiptOutflows, saleModels } from '../../../packages/core/sale-alerts';
import { api } from './api';
import { MarketChart, price, utc } from './MarketChart';
import { NoncePanel } from './NoncePanel';
import './market-replay.css';

const amount = (e: Event, n = e.amount) =>
  formatAmount(n, e.asset.decimals, e.asset.decimals) + ' ' + e.asset.symbol;
const external = { target: '_blank', rel: 'noreferrer' } as const;

// Journal revisions change when following payments. The original fill does not.
const recent = new Map<string, { expires: number; data?: unknown; error?: string }>();
function useRecord<T>(url?: string, cacheKey?: string) {
  const [result, setResult] = useState<{ url: string; data?: T; error?: string }>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!url) return;
    const saved = cacheKey ? recent.get(cacheKey) : undefined;
    if (saved && saved.expires > Date.now()) {
      setResult({ url, data: saved.data as T, error: saved.error });
      return;
    }
    function remember(value: { data?: T; error?: string }) {
      if (!cacheKey) return;
      recent.set(cacheKey, { ...value, expires: Date.now() + 60_000 });
      if (recent.size > 64) recent.delete(recent.keys().next().value!);
    }
    const controller = new AbortController();
    api<T>(url, { signal: controller.signal }).then(
      (data) => {
        if (!controller.signal.aborted) {
          remember({ data });
          setResult({ url, data });
        }
      },
      (error) => {
        if (!controller.signal.aborted) {
          const message =
            error.status === 404 ? error.message.replace(/^HTTP 404 · /, '') : error.message;
          if (error.status === 404) remember({ error: message });
          setResult({ url, error: message });
        }
      },
    );
    return () => controller.abort();
  }, [url, attempt, cacheKey]);
  const current = result?.url === url ? result : undefined;
  return {
    data: current?.data,
    problem: current?.error && (
      <p role="alert">
        {current.error}{' '}
        <button
          className="link"
          onClick={() => {
            if (cacheKey) recent.delete(cacheKey);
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
  mapRoute?: (tx: NormalizedTransaction, ids: string[], event: Event) => void;
  highlight: (event: Event, stage: Action) => void;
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
        for (const id of action.swap?.input ?? []) names.set(id, venueName(action));
        if (action.poolSwap) names.set(action.poolSwap.input, venueName(action));
      }
    return names;
  }, [s.transactions]);
  const receiver = recipient(output);
  const history = s.coverage.filter(
    (c) => c.afterOutput && c.address === historyAddress(output) && c.fromSlot === output.slot,
  );
  const checked = history[0];
  const complete = history.find((c) => c.status === 'complete');
  return (
    <section className="mr-proceeds" aria-label="Where the proceeds went">
      <header>
        <strong>Later payments</strong>
        <a href={'https://solscan.io/account/' + receiver} title={receiver} {...external}>
          From {short(receiver)} ↗
        </a>
      </header>
      <small>
        Tracking the full receipt of {amount(output)} at instruction {output.path}.
      </small>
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
              <small>Estimated share of the receipt in this payment</small>
              <dl className="mr-models" aria-label="Estimated share from this receipt">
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
      {event.asset.mint === 'SOL' ? (
        <small>Native SOL</small>
      ) : (
        <a
          {...external}
          title={event.asset.mint}
          href={'https://solscan.io/token/' + event.asset.mint}
        >
          {short(event.asset.mint, 6)} ↗
        </a>
      )}
    </div>
  );
}
function Execution({
  url,
  tx,
  leg,
  route,
}: {
  url: string;
  tx: NormalizedTransaction;
  leg: MarketLeg;
  route: MarketRoute;
}) {
  const { action: poolAction, input, output } = leg;
  const swap = poolAction.poolSwap;
  const settlement = swap.settlement;
  const address = swap.pool ?? settlement!.address;
  const rfq = settlement?.kind === 'rfq';
  const lending = settlement?.kind === 'lend-redeem',
    exchange = settlement?.kind === 'hylo-exchange';
  const redeem = lending || settlement?.kind === 'stake-withdraw';
  const description = lending
    ? 'Lending market'
    : exchange
      ? 'Collateral pair'
      : rfq
        ? 'Market maker'
        : settlement
          ? 'Stake pool'
          : poolAction.protocol === 'Pump.fun'
            ? 'Bonding curve'
            : isOrderBook(poolAction.program)
              ? 'Order book'
              : 'Pool';
  const fees = tx.events.filter(
    (e) =>
      swap.fees?.includes(e.id) ||
      (rfq &&
        route.legs.length === 1 &&
        e.id !== input.id &&
        route.inputs.includes(e) &&
        e.source === input.source &&
        e.asset.id === input.asset.id),
  );
  const { data, problem } = useRecord<Series>(
    tx.time != null && swap.pool ? url : undefined,
    tx.hash + '/' + poolAction.id + '/' + swap.pool,
  );
  if (!input || !output || BigInt(input.amount) <= 0n || BigInt(output.amount) <= 0n)
    return <p>Exact swap amounts unavailable.</p>;
  const base = data?.baseMint === marketMint(output.asset.mint) ? output : input,
    quote = base === input ? output : input;
  const fill =
    Number(BigInt(quote.amount) * 10n ** BigInt(base.asset.decimals)) /
    Number(BigInt(base.amount) * 10n ** BigInt(quote.asset.decimals));
  const matches =
    data &&
    data.pool === swap.pool &&
    data.baseMint === marketMint(base.asset.mint) &&
    data.quoteMint === marketMint(quote.asset.mint);
  return (
    <>
      <div className="mr-pair">
        <Token
          caption={
            rfq
              ? 'Paid to maker'
              : redeem || input.kind === 'burn'
                ? 'Burned'
                : exchange
                  ? 'Exchanged'
                  : settlement
                    ? 'Staked'
                    : 'Into pool'
          }
          event={input}
        />
        <ArrowRight size={15} />
        <Token
          caption={
            settlement
              ? output.kind === 'mint'
                ? 'Minted to recipient'
                : 'Received'
              : fees.some((e) => e.path === output.path && e.target.startsWith('withheld:'))
                ? 'Received after withholding'
                : 'Out of pool'
          }
          event={output}
        />
      </div>
      <div className="mr-venue">
        <strong>
          {venueName(poolAction)} · {description}
        </strong>
        <a {...external} href={'https://solscan.io/tx/' + tx.signature} title={tx.signature}>
          Instruction {poolAction.path} ↗
        </a>
      </div>
      <a
        className="mr-pool"
        {...external}
        href={'https://solscan.io/account/' + address}
        aria-label={(settlement ? description : 'Pool') + ' ' + address}
      >
        <span>{address}</span>
        <ExternalLink size={13} />
      </a>
      <ExecutionEvidence tx={tx} leg={leg} route={route} />
      {settlement?.retained && (
        <small>
          Retained by the router · {amount(output, settlement.retained.amount)} in{' '}
          <a {...external} href={'https://solscan.io/account/' + settlement.retained.account}>
            {short(settlement.retained.account)} ↗
          </a>
        </small>
      )}
      {fees.length > 0 && (
        <FeeBreakdown
          fees={fees}
          input={input}
          output={output}
          settlement={settlement?.kind}
          cashback={swap.cashback}
        />
      )}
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
            {settlement && fees.length > 0 && (
              <small className="mr-rate-caption">
                {redeem
                  ? 'Per token burned'
                  : exchange
                    ? input.kind === 'burn'
                      ? 'Per token burned, excluding fees'
                      : 'Exchange rate'
                    : rfq
                      ? 'Maker rate'
                      : 'Staking rate'}
              </small>
            )}
            <strong>{price(fill)}</strong> {quote.asset.symbol} per {base.asset.symbol}
          </div>
          {tx.time != null && <small>{utc(tx.time)} UTC</small>}
          {settlement ? (
            <p>
              {lending
                ? 'Lending shares were burned and the underlying asset was paid out.'
                : exchange
                  ? 'This rate comes from the executed Hylo conversion.'
                  : rfq
                    ? 'The trader settled directly with the maker.'
                    : 'This rate comes from the staking operation.'}{' '}
              There is no trading pool chart for this execution.
            </p>
          ) : tx.time == null ? (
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
    </>
  );
}

function ExecutionEvidence({
  tx,
  leg,
  route,
}: {
  tx: NormalizedTransaction;
  leg: MarketLeg;
  route: MarketRoute;
}) {
  const { action, input, output } = leg,
    swap = action.poolSwap,
    e = swap.jupiterEvent ?? swap.executionOnly ?? swap.aggregateEvent,
    variant = swap.jupiterEvent?.variant ?? swap.aggregateEvent?.variant;
  const result = jupiterComparison(tx, leg);
  const text = {
    aggregate:
      'Jupiter combined several executions in one event. The amounts above belong to this execution.',
    'event-only': 'The event amounts match both token transfers. The adapter cannot be confirmed.',
    exact: 'Both amounts match the token transfers.',
    native: 'Amounts match with SOL represented as WSOL by Jupiter.',
    fees: 'Amounts reconcile after the itemized fees or rebate.',
    'input-limit':
      'Jupiter reports the instruction input limit. The transfer shows the actual debit. The output matches.',
    'lot-budget':
      'The venue filled whole trading lots. This stage left part of the Jupiter budget unspent.',
    'book-budget':
      'Jupiter reports the order budget. The fill records and token transfers agree on the actual spend and output.',
    'quote-budget':
      'Jupiter reports the RFQ input budget. The maker received the executed amount above.',
    'different-amounts':
      'Router amounts differ from the venue transfers. Check the individual debits.',
    'different-mints': 'Jupiter reports different mints. Check the original instruction.',
    absent: 'No matching Jupiter execution event.',
  }[result];
  const conflict = result.startsWith('different-');
  const inferred = !!swap.inferred;
  const label = inferred
    ? swap.settlement
      ? 'Inferred settlement layout'
      : 'Inferred pool layout'
    : 'Instruction schema';
  return (
    <div className="mr-evidence">
      {inferred ? (
        <small className="mr-warning">
          {label} ·{' '}
          <a {...external} href={'https://solscan.io/tx/' + tx.signature}>
            Check accounts ↗
          </a>
        </small>
      ) : (
        action.source?.startsWith('https://') && (
          <small>
            <a {...external} href={action.source}>
              {label} ↗
            </a>{' '}
            · {action.instruction}
          </small>
        )
      )}
      {input.batchIndex != null && (
        <small>
          Debit · Instruction {input.path} · batch item {input.batchIndex + 1}
        </small>
      )}
      {output.batchIndex != null && (
        <small>
          Credit · Instruction {output.path} · batch item {output.batchIndex + 1}
        </small>
      )}
      {e && !variant && (
        <small className="mr-warning">
          Jupiter plan only partially decoded. Amounts below come from the execution event.
        </small>
      )}
      {!e && route.router?.protocol === 'Jupiter' && (
        <small>Jupiter amounts could not be checked for this stage.</small>
      )}
      {e && (
        <details
          open={
            conflict ||
            result === 'aggregate' ||
            result === 'input-limit' ||
            result === 'lot-budget' ||
            result === 'book-budget' ||
            undefined
          }
        >
          <summary className={conflict ? 'mr-warning' : undefined}>
            {
              {
                'event-only': 'Amounts match the event only',
                exact: 'Jupiter amounts match',
                aggregate: 'Combined executions match one Jupiter event',
                native: 'Jupiter amounts match · SOL / WSOL',
                fees: swap.cashback
                  ? 'Jupiter total includes cashback and fees'
                  : 'Jupiter amounts reconcile with fees',
                'input-limit': 'Jupiter limit exceeds the actual debit',
                'lot-budget': 'Jupiter budget · whole lots filled',
                'book-budget': 'Order filled below the Jupiter budget',
                'quote-budget': 'Jupiter reports the quote budget',
                'different-amounts': 'Jupiter amounts differ',
                'different-mints': 'Jupiter mints differ',
                absent: '',
              }[result]
            }
          </summary>
          <small>
            {text} {inferred && 'The pool or settlement account remains inferred.'}
            {swap.aggregateEvent && (
              <>
                {' '}
                The combined event identifies the last program in this group.{' '}
                <a
                  {...external}
                  href={'https://solscan.io/account/' + swap.aggregateEvent.reportedProgram}
                >
                  Program ↗
                </a>
              </>
            )}
          </small>
          <small>
            {swap.aggregateEvent
              ? 'Total across instructions ' + swap.aggregateEvent.paths.join(', ')
              : 'Jupiter reported'}{' '}
            {result === 'different-mints'
              ? e.inputAmount +
                ' raw ' +
                e.inputMint +
                ' → ' +
                e.outputAmount +
                ' raw ' +
                e.outputMint
              : amount(input, e.inputAmount) + ' → ' + amount(output, e.outputAmount)}
          </small>
          {result === 'input-limit' && (
            <small>
              Spent including fees {amount(input, String(executionAmounts(tx, leg).debit))} · Below
              limit by{' '}
              {amount(input, String(BigInt(e.inputAmount) - executionAmounts(tx, leg).debit))}
            </small>
          )}
          {result === 'book-budget' && swap.bookBudget && (
            <>
              <small>
                Spent {amount(input, swap.bookBudget.spent)} · Unspent on this step{' '}
                {amount(input, swap.bookBudget.remainder)}
              </small>
              <small>
                {swap.bookBudget.evidence}{' '}
                <a href={swap.bookBudget.source} {...external}>
                  Order rules ↗
                </a>
              </small>
            </>
          )}
          {result === 'lot-budget' && swap.lotFill && (
            <>
              <small>
                Spent {amount(input, swap.lotFill.spent)} · Unspent on this step{' '}
                {amount(input, swap.lotFill.remainder)}
              </small>
              <small>
                {swap.lotFill.lots} lots ×{' '}
                {amount(swap.lotFill.lotAsset === 'input' ? input : output, swap.lotFill.lotAmount)}{' '}
                ·{' '}
                <a href={swap.lotFill.source} {...external}>
                  Fill details ↗
                </a>
              </small>
              <small>{swap.lotFill.evidence}</small>
            </>
          )}
          {result === 'different-amounts' &&
            (
              [
                [input, e.inputAmount],
                [output, e.outputAmount],
              ] as const
            ).map(([transfer, reported]) => {
              const delta = BigInt(reported) - BigInt(transfer.amount);
              return (
                delta !== 0n && (
                  <small key={transfer.id}>
                    Jupiter reports {amount(transfer, String(delta < 0n ? -delta : delta))}{' '}
                    {delta > 0n ? 'more' : 'less'} than the{' '}
                    {transfer === input ? 'input' : 'output'} transfer.
                  </small>
                )
              );
            })}
          <small>
            Executed by{' '}
            <a {...external} href={'https://solscan.io/account/' + action.program}>
              {venueName(action)} ↗
            </a>{' '}
            {variant
              ? '· Jupiter adapter ' + variant
              : '· Adapter unknown. Only the execution event was verified.'}
          </small>
          <small>
            <a {...external} href={'https://solscan.io/tx/' + tx.signature}>
              Event {e.path} · entry {e.index + 1} ↗
            </a>
            {' · '}
            {route.router?.source && (
              <a
                {...external}
                href={
                  variant
                    ? route.router.source
                    : 'https://idl.solana.com/api/idl?programId=' + route.router.program
                }
              >
                Jupiter IDL ↗
              </a>
            )}
          </small>
        </details>
      )}
    </div>
  );
}

function FeeBreakdown({
  fees,
  input,
  output,
  settlement,
  cashback,
}: {
  fees: Event[];
  input: Event;
  output: Event;
  settlement?: 'rfq' | 'stake-deposit' | 'stake-withdraw' | 'lend-redeem' | 'hylo-exchange';
  cashback?: MarketLeg['action']['poolSwap']['cashback'];
}) {
  const extra = fees
    .filter((e) => e.source === input.source && e.asset.id === input.asset.id)
    .reduce((n, e) => n + BigInt(e.amount), 0n);
  const deducted = fees
    .filter((e) => e.source === output.target && e.asset.id === output.asset.id)
    .reduce((n, e) => n + BigInt(e.amount), 0n);
  const paid = BigInt(input.amount) + extra,
    received = BigInt(output.amount) - deducted;
  return (
    <details className="mr-fees" open={!!settlement || !!cashback || undefined}>
      <summary>
        {extra > 0n
          ? (cashback || settlement === 'rfq' ? 'Total debited · ' : 'Paid with separate fees · ') +
            amount(input, String(paid))
          : deducted > 0n && received > 0n
            ? 'After separate fees · ' + amount(output, String(received))
            : fees.some((e) => e.target.startsWith('withheld:'))
              ? 'Token-2022 withholding'
              : 'Separate fee transfers'}
      </summary>
      {fees.map((e) =>
        e.target.startsWith('withheld:') ? (
          <div key={e.id}>
            Withheld · {amount(e)}
            <small>{e.evidence.split(' · ').slice(1).join(' · ')}</small>
          </div>
        ) : (
          <div key={e.id}>
            {e.id === cashback?.transfer ? 'Cashback accrued · ' : cashback ? 'Fee · ' : ''}
            {amount(e)} →{' '}
            <a {...external} href={'https://solscan.io/account/' + e.target} title={e.target}>
              {short(e.target)} ↗
            </a>
          </div>
        ),
      )}
      {cashback && (
        <small>
          Instruction {cashback.eventPath} confirms cashback sent to the{' '}
          <a {...external} href={'https://solscan.io/account/' + cashback.accumulator}>
            volume accumulator ↗
          </a>
          . Claiming it is a separate transaction.
        </small>
      )}
      {(extra > 0n || deducted > 0n) && received > 0n && (
        <div>
          Including these debits ·{' '}
          {price(
            Number(received * 10n ** BigInt(input.asset.decimals)) /
              Number(paid * 10n ** BigInt(output.asset.decimals)),
          )}{' '}
          {output.asset.symbol} per {input.asset.symbol}
        </div>
      )}
      <small>
        Network costs are excluded.{' '}
        {fees.some((e) => e.target.startsWith('withheld:'))
          ? 'Token-2022 withholding stays locked on the destination account. The displayed credit is net.'
          : ''}
      </small>
    </details>
  );
}

type Stage = { route: MarketRoute; leg: MarketLeg };
function total(events: Event[]) {
  const first = events[0];
  if (!first || events.some((e) => e.asset.id !== first.asset.id)) return;
  return amount(first, String(events.reduce((n, e) => n + BigInt(e.amount), 0n)));
}
// These movements explain the transaction balance. Keep them apart from
// the quoted fill and proceeds, even when the token account is also the trader.
function NativeSettlement({ tx }: { tx: NormalizedTransaction }) {
  const refunds = tx.events.filter(
    (e) =>
      e.warning && /^Inferred ((rent|(?:temporary )?account) refund|manager fee)/.test(e.warning),
  );
  const funding = tx.events.filter(
    (e) => e.kind === 'transfer' && e.id === tx.signature + ':' + e.path + ':funding',
  );
  const closes = tx.events.filter((e) => e.kind === 'close' && !e.id.includes(':native-'));
  const unwraps = tx.events.filter((e) => e.kind === 'unwrap');
  const closeFor = (e: Event) =>
    closes.find((c) => c.source === e.source && instructionKey(c) === instructionKey(e));
  const detailed = unwraps.filter(
    (e) => !closeFor(e) || closes.filter((c) => c.source === e.source).length > 1,
  );
  if (!refunds.length && !funding.length && !detailed.length) return null;
  return (
    <>
      {detailed.length > 0 && (
        <details className="mr-fees">
          <summary>
            WSOL → SOL · {detailed.length} {detailed.length === 1 ? 'conversion' : 'conversions'}
          </summary>
          {detailed.map((e) => {
            const close = closeFor(e);
            return (
              <small key={e.id}>
                Instruction {instructionKey(e)} · {close ? 'At close' : 'Withdrawal'} · {amount(e)}{' '}
                →{' '}
                <a {...external} href={'https://solscan.io/account/' + e.target}>
                  {short(e.target)}
                </a>
                {close && <> · Separate account return {amount(close)}</>}
              </small>
            );
          })}
        </details>
      )}
      {refunds.map((e) => (
        <details key={e.id} className="mr-fees">
          <summary className="mr-warning">
            {e.kind === 'fee'
              ? 'Inferred manager fee'
              : e.warning?.startsWith('Inferred rent')
                ? 'Inferred rent refund'
                : 'Inferred account refund'}{' '}
            · {amount(e)}
          </summary>
          <small>
            {e.warning}{' '}
            {refundSchema(e.program) && (
              <a {...external} href={refundSchema(e.program)}>
                Instruction schema ↗
              </a>
            )}
          </small>
          <small>
            <a {...external} href={'https://solscan.io/account/' + e.source}>
              {short(e.source)}
            </a>{' '}
            →{' '}
            <a {...external} href={'https://solscan.io/account/' + e.target}>
              {short(e.target)}
            </a>
          </small>
        </details>
      ))}
      {funding.map((e) => {
        const rent = tx.events.find(
          (x) => x.kind === 'rent' && x.path === e.path && x.target === e.target,
        );
        const close = closes.find((x) => x.source === e.target && x.ordinal > e.ordinal);
        const unwrapped = tx.events.find(
          (x) =>
            close &&
            x.kind === 'unwrap' &&
            x.source === e.target &&
            instructionKey(x) === instructionKey(close),
        );
        return (
          <details key={e.id} className="mr-fees">
            <summary>WSOL funding · {amount(e)} plus reserve</summary>
            <small>
              Token account{' '}
              <a {...external} href={'https://solscan.io/account/' + e.target}>
                {short(e.target)} ↗
              </a>{' '}
              · instruction {e.path}
            </small>
            {rent && (
              <small>
                Reserve {amount(rent)} · {rent.evidence.split(' · ').at(-1)}
              </small>
            )}
            {tx.events
              .filter(
                (x) =>
                  x.kind === 'wrap' &&
                  x.source === e.target &&
                  x.ordinal >= e.ordinal &&
                  (!close || x.ordinal < close.ordinal),
              )
              .map((x) => (
                <small key={x.id}>
                  Wrapped {amount(x)} · instruction {x.path}
                </small>
              ))}
            {unwrapped && (
              <small>Unspent at close · {amount(unwrapped)} converted back to SOL</small>
            )}
            {close && (
              <small>
                Reserve returned · {amount(close)} · instruction {close.path}
              </small>
            )}
          </details>
        );
      })}
    </>
  );
}
function RouteSummary({ route, complete }: { route: MarketRoute; complete: boolean }) {
  const from = total(route.inputs),
    to = total(route.receipts);
  if (
    !from ||
    !to ||
    (route.legs.length < 2 &&
      !route.router?.zeroExecutions?.length &&
      !route.legs[0]?.action.poolSwap.settlement)
  )
    return null;
  return (
    <div className="mr-total">
      <small>
        {complete ? 'Whole route' : 'Observed endpoints · link incomplete'} · {route.inputs.length}{' '}
        in / {route.receipts.length} out
      </small>
      <strong>
        {complete ? (
          <>
            {from} → {to}
          </>
        ) : (
          <>
            Debit {from} · Credit {to}
          </>
        )}
      </strong>
      {route.router?.zeroExecutions?.map((z) => (
        <small key={z.path}>
          <a href={'https://solscan.io/account/' + z.market} {...external}>
            Manifest ↗
          </a>{' '}
          · 0 in / 0 out · Instruction {z.path} and Jupiter event {z.report}. No trade on this
          branch.
        </small>
      ))}
      {route.alternateReceipt && (
        <small>
          Declared destination received zero. The trader received {to} in{' '}
          <a
            href={'https://solscan.io/account/' + route.receipts[0].target}
            title={route.receipts[0].target}
            {...external}
          >
            {short(route.receipts[0].target)} ↗
          </a>
          . Both account balances reconcile.
        </small>
      )}
      {route.rebates?.length && (
        <small>Separate host rebate · {total(route.rebates)} excluded from swap proceeds.</small>
      )}
      {route.outsideSettlement?.map((e) => (
        <small key={e.id}>
          Separate {e.source === route.inputs[0].source ? 'debit' : 'credit'} · {amount(e)} ·
          instruction {instructionKey(e)} · excluded from the swap
        </small>
      ))}
      {route.circularSettlement && (
        <small>
          Round trip · Both transfers settled on the same trader account. One declared Jupiter
          account was unused within the route. The full account journal reconciles.
        </small>
      )}
    </div>
  );
}
function Flow({
  stage,
  stages,
  pick,
  open,
}: {
  stage: Stage;
  stages: Stage[];
  pick: (s: Stage) => void;
  open: (e: Event) => void;
}) {
  const { leg, route } = stage;
  const target = (e: Event) => (
    <a href={'https://solscan.io/account/' + e.target} title={e.target} {...external}>
      {short(e.target)} ↗
    </a>
  );
  return (
    <section className="mr-flow" aria-label="Movement within transaction">
      <strong>After this stage</strong>
      <div>
        {amount(leg.output)} → {target(leg.output)}
      </div>
      {leg.output.asset.mint !== 'SOL' && (
        <small>
          Credited token account · Owner{' '}
          {leg.output.targetOwner ? (
            <a href={'https://solscan.io/account/' + leg.output.targetOwner} {...external}>
              {short(leg.output.targetOwner)} ↗
            </a>
          ) : (
            'unknown'
          )}
        </small>
      )}
      {leg.onward.map((hop, i) => {
        const e = hop.event;
        const next = stages.find((s) => s.leg.action.id === hop.nextActionId);
        return (
          <div className="mr-hop" key={e.id + '-' + i}>
            <small>
              Instruction {e.path} ·{' '}
              {e.kind === 'unwrap'
                ? 'Unwrapped to SOL'
                : next
                  ? next.route === route
                    ? 'Next stage'
                    : 'Another swap'
                  : route.receipts.some((r) => r.id === e.id)
                    ? 'Route receipt'
                    : stages.some((s) => s.leg.action.poolSwap.fees?.includes(e.id))
                      ? 'Pool fee'
                      : 'Transfer'}
            </small>
            <div>
              <button className="link" title="Inspect this transfer" onClick={() => open(e)}>
                {amount(e)}
              </button>{' '}
              →{' '}
              {e.kind === 'burn'
                ? 'Burned'
                : e.target.startsWith('withheld:')
                  ? 'Withheld on recipient account'
                  : target(e)}
            </div>
            {next && (
              <button className="link mr-next" onClick={() => pick(next)}>
                Stage {stages.indexOf(next) + 1} · {venueName(next.leg.action)} →
              </button>
            )}
            {hop.mixed && (
              <small className="mr-warning">
                Funds mixed. From this stage:{' '}
                {hop.minAmount === hop.maxAmount
                  ? amount(e, hop.minAmount)
                  : amount(e, hop.minAmount) + ' – ' + amount(e, hop.maxAmount)}
                . Ranges across payments overlap.
              </small>
            )}
          </div>
        );
      })}
      {!leg.receipts.length && !leg.onward.length && (
        <small>No verified onward transfer from this account in this transaction.</small>
      )}
    </section>
  );
}

export function MarketReplay({
  mapRoute,
  s,
  tx,
  selected,
  action,
  shareToken,
  open,
  follow,
  disabled,
  highlight,
}: Props) {
  const prefix = shareToken
    ? '/public/' + encodeURIComponent(shareToken)
    : '/traces/' + encodeURIComponent(s.id);
  const query =
    '?' + new URLSearchParams({ revision: String(s.revision), signature: tx.signature });
  const legacy = needsPoolSwaps(tx);
  const { data, problem } = useRecord<
    Pick<
      NormalizedTransaction,
      | 'actions'
      | 'events'
      | 'balances'
      | 'poolDecoderVersion'
      | 'warnings'
      | 'transferFeeSchedules'
      | 'nonce'
    >
  >(legacy ? prefix + '/market-swaps' + query : undefined);
  const verified = useMemo(() => (data ? { ...tx, ...data } : tx), [tx, data]);
  const journal = useMemo(
    () =>
      verified === tx
        ? s
        : {
            ...s,
            transactions: s.transactions.map((t) => (t.signature === tx.signature ? verified : t)),
          },
    [s, tx, verified],
  );
  const stages = useMemo(
    () => marketRoutes(verified).flatMap((route) => route.legs.map((leg) => ({ route, leg }))),
    [verified],
  );
  const [chosen, setChosen] = useState('');
  const top = useRef<HTMLElement>(null);
  const matched =
    stages.find(({ leg }) => leg.action.id === action?.id && !selected) ??
    stages.find(
      ({ leg }) =>
        leg.input.id === selected?.id ||
        leg.output.id === selected?.id ||
        leg.action.poolSwap.fees?.includes(selected?.id ?? ''),
    ) ??
    stages.find(
      ({ leg }) =>
        leg.receipts.some((e) => e.id === selected?.id) ||
        leg.onward.some((h) => h.event.id === selected?.id),
    ) ??
    stages.find(({ route }) => route.inputs.some((e) => e.id === selected?.id)) ??
    stages.find(({ route }) => route.router?.id !== undefined && route.router.id === action?.id) ??
    stages.find(({ leg }) => leg.action.path === action?.path && action?.kind === 'swap');
  const stage = matched && (stages.find((s) => s.leg.action.id === chosen) ?? matched);
  const output = stage?.leg.output.id;
  useEffect(() => {
    if (!output) return;
    // Navigation belongs to this browser entry. Selecting a pool must not edit the case.
    const marketStage = { caseId: s.id, signature: tx.signature, output };
    history.replaceState({ ...history.state, marketStage }, '');
    return () => {
      if (history.state?.marketStage?.output === output)
        history.replaceState({ ...history.state, marketStage: undefined }, '');
    };
  }, [s.id, tx.signature, output]);
  // A selected transaction in an older multi-transaction map is enriched
  // lazily. Reuse that evidence for nonce operations, including failures.
  const savedNonce =
    !tx.nonce?.length && verified.nonce?.length ? (
      <NoncePanel key={tx.signature} tx={verified} selectedPath={selected?.path} />
    ) : null;
  if (tx.failed) return savedNonce;
  const omitted = missingMarketInstructions(
    verified,
    stages.map((s) => s.route.router?.id),
  );
  if (!stage) {
    if (legacy && !data) return problem || <small>Checking pool instructions…</small>;
    const notices = [
      ...omitted,
      ...verified.warnings.filter(
        (w) => w.startsWith('Manifest self-match at ') || w.startsWith('Unexplained '),
      ),
    ];
    if (notices.length)
      return (
        <>
          {savedNonce}
          {notices.map((w) => (
            <p key={w} className="mr-warning">
              {w}
            </p>
          ))}
        </>
      );
    const reasons = nonPoolReasons(verified.actions, selected?.path ?? action?.path);
    if (reasons.length)
      return (
        <>
          {savedNonce}
          <p className="fine-print">Market Replay · {reasons.join(' ')}</p>
        </>
      );
    if (action?.kind !== 'swap') return savedNonce;
    return (
      <>
        {savedNonce}
        <p className="fine-print">
          Market Replay · No verified pool and transfer pair for this instruction.
        </p>
      </>
    );
  }
  const { route, leg } = stage;
  const pick = (next: Stage) => {
    setChosen(next.leg.action.id);
    highlight(next.leg.output, next.leg.action);
    top.current?.scrollIntoView({ block: 'start' });
  };
  const receipts = leg.receipts;
  const review = reviewRoute(verified, route);
  const canAdd =
    mapRoute &&
    (s.view.walletAddress || s.rootEventId || s.transactions.length > 1) &&
    !s.view.marketEvents?.includes(leg.output.id) &&
    !s.view.focusEvents?.includes(leg.output.id);
  return (
    <section className="market-replay" aria-label="Market Replay" ref={top}>
      {savedNonce}
      <header>
        <strong>Market Replay</strong>
        <button
          className="link mr-jump"
          onClick={() => top.current?.querySelector('.mr-flow')?.scrollIntoView({ block: 'start' })}
        >
          Follow funds ↓
        </button>
      </header>
      {omitted.map((message) => (
        <small className="mr-warning" key={message}>
          {message}
        </small>
      ))}
      {route.router && (
        <small>
          Via {route.router.protocol} · Instruction {route.router.path}
        </small>
      )}
      <details
        className={
          'mr-review' +
          (!review.pathComplete || review.unmatched.length || review.balances.length
            ? ' mr-warning'
            : '')
        }
        open={!review.pathComplete || undefined}
      >
        <summary>
          {review.title}
          {review.qualified ? ' · Inferred details' : ''}
        </summary>
        <small>
          {review.steps} executed steps · {route.legs.length} fills
          {review.zero ? ' · ' + review.zero + ' verified zero fills' : ''}
        </small>
        {review.details.map((line, i) => (
          <small key={i}>{line}</small>
        ))}
        {review.matched && (
          <small>
            Transfers agree with Jupiter after the adjustments shown for each stage. The transaction
            balances reconcile. Ownership and attribution after mixing require separate evidence.
          </small>
        )}
      </details>
      <RouteSummary route={route} complete={review.pathComplete} />
      {verified.warnings
        .filter(
          (w) =>
            w.startsWith('Trace origin now') ||
            w.startsWith('The saved partial origin') ||
            w.startsWith('The saved duplicate fee'),
        )
        .map((w) => (
          <small className="mr-warning" key={w}>
            {w}
          </small>
        ))}
      <NativeSettlement tx={verified} />
      {canAdd && (
        <button
          className="secondary full"
          disabled={disabled}
          onClick={() => {
            mapRoute(
              verified,
              marketFocus(verified)?.ids ?? verified.events.map((e) => e.id),
              leg.output,
            );
          }}
        >
          Show route on this map
        </button>
      )}
      {stages.length > 1 && (
        <nav className="mr-stages" aria-label="Pool executions in instruction order">
          {stages.map((item, i) => {
            const { action: a, input, output } = item.leg;
            const next = [
              ...new Set(
                item.leg.onward
                  .map((h) => stages.findIndex((x) => x.leg.action.id === h.nextActionId) + 1)
                  .filter(Boolean),
              ),
            ];
            const address = a.poolSwap.pool ?? a.poolSwap.settlement.address;
            return (
              <button
                key={a.id}
                aria-pressed={item === stage}
                data-execution-stage={address}
                data-pool-stage={a.poolSwap.pool ?? undefined}
                title={address}
                onClick={() => pick(item)}
              >
                <span>{i + 1}</span>
                <span>
                  <strong>{venueName(a)}</strong>
                  <small>
                    <TokenIcon
                      fill={{
                        input,
                        output,
                        signature: tx.signature,
                        venue: venueName(a),
                        path: a.path,
                        stage: true,
                        inferred: a.poolSwap.inferred,
                      }}
                      time={input.time}
                      asset={input.asset}
                    />
                    {input.asset.symbol} →{' '}
                    <TokenIcon
                      fill={{
                        input,
                        output,
                        signature: tx.signature,
                        venue: venueName(a),
                        path: a.path,
                        stage: true,
                        inferred: a.poolSwap.inferred,
                      }}
                      time={output.time}
                      asset={output.asset}
                    />
                    {output.asset.symbol}
                    {a.poolSwap.inferred ? ' · Inferred' : ''}
                  </small>
                </span>
                <span>
                  {short(address, 4)}
                  {next.length > 0 && (
                    <small>
                      To {next.length === 1 ? 'stage' : 'stages'} {next.join(', ')}
                    </small>
                  )}
                </span>
              </button>
            );
          })}
        </nav>
      )}
      {verified.warnings
        .filter((w) =>
          /^(Manifest self-match at |Trace origin adjusted|Jupiter [\d.]+ · Cannot verify)/.test(w),
        )
        .map((w) => (
          <p key={w} className="mr-warning">
            {w}
          </p>
        ))}
      <Execution
        route={route}
        key={leg.action.id}
        tx={verified}
        leg={leg}
        url={prefix + '/market-replay' + query + '&actionId=' + encodeURIComponent(leg.action.id)}
      />
      <Flow stage={stage} stages={stages} pick={pick} open={open} />
      {!leg.receipts.length && route.receipts.length > 0 && (
        <p>
          A destination credit is visible, but no path connects it to this stage. Select the credit
          directly to inspect it.
        </p>
      )}
      {receipts.map((output) => (
        <Proceeds
          key={output.id}
          s={journal}
          output={output}
          open={open}
          follow={follow}
          disabled={disabled}
        />
      ))}
    </section>
  );
}
