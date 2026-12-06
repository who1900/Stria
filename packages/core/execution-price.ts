import { formatAmount, type Event, type NormalizedTransaction } from './types.js';

type Side = Pick<Event, 'amount' | 'asset'>;
export type Fill = {
  input: Side;
  output: Side;
  signature: string;
  venue: string;
  path: string;
  stage: boolean;
  inferred?: boolean;
};
function total(events: (Event | undefined)[]): Side | undefined {
  const asset = events[0]?.asset;
  if (
    !asset ||
    events.some(
      (e) =>
        !e ||
        e.asset.mint !== asset.mint ||
        e.asset.decimals !== asset.decimals ||
        !/^\d+$/.test(e.amount),
    )
  )
    return;
  return { asset, amount: events.reduce((sum, e) => sum + BigInt(e!.amount), 0n).toString() };
}
export function execution(tx: NormalizedTransaction, event: Event): Fill | undefined {
  if (tx.failed) return;
  let id = event.id;
  // A separate unwrap can reference a swap only when the exact token account
  // received that amount in a single movement before it was closed.
  if (event.kind === 'unwrap') {
    const credits = tx.events
      .slice(0, tx.events.indexOf(event))
      .filter(
        (e) =>
          e.asset.mint === event.asset.mint &&
          (e.target === event.source || e.source === event.source),
      );
    if (
      credits.length !== 1 ||
      credits[0].target !== event.source ||
      credits[0].amount !== event.amount
    )
      return;
    id = credits[0].id;
  }
  const matches = tx.actions.filter(
    (a) => a.swap && [...a.swap.input, ...a.swap.output].includes(id),
  );
  if (matches.length > 1) return;
  const pools = tx.actions.filter(
    (a) => a.poolSwap && (a.poolSwap.input === id || a.poolSwap.output === id),
  );
  const action = matches[0] ?? (pools.length === 1 ? pools[0] : undefined);
  if (!action) return;
  const swap = matches.length ? action.swap : undefined;
  const legs = swap ?? { input: [action.poolSwap!.input], output: [action.poolSwap!.output] };
  const ids = [...legs.input, ...legs.output];
  if (new Set(ids).size !== ids.length) return;
  const lookup = (key: string) => tx.events.find((e) => e.id === key);
  const input = total(legs.input.map(lookup)),
    output = total(legs.output.map(lookup));
  if (
    !input ||
    !output ||
    input.asset.mint === output.asset.mint ||
    input.amount === '0' ||
    output.amount === '0'
  )
    return;
  return {
    input,
    output,
    signature: tx.signature,
    venue: action.protocol || 'Swap',
    path: action.path,
    stage: !swap,
    inferred: !swap && action.poolSwap?.inferred,
  };
}
export const units = (s: Side) => formatAmount(s.amount, s.asset.decimals, s.asset.decimals);
export function rate(fill: Fill, mint: string) {
  const [base, other] =
    fill.input.asset.mint === mint ? [fill.input, fill.output] : [fill.output, fill.input];
  if (base.asset.mint !== mint || other.asset.mint === mint) return;
  const value =
    (Number(other.amount) / Number(base.amount)) *
    10 ** (base.asset.decimals - other.asset.decimals);
  if (Number.isFinite(value) && value > 0) return { value, other: other.asset };
}
type Point = { time: number; price: number; kind: 'minute' | 'sample'; source: string };
export function prices(series: Point[], other?: Point[]) {
  if (!other) return series;
  const byTime = new Map(other.map((p) => [p.kind + ':' + p.time, p.price]));
  return series.flatMap((p) => {
    const denom = byTime.get(p.kind + ':' + p.time);
    return denom ? [{ ...p, price: p.price / denom }] : [];
  });
}
