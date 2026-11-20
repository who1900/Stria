import { bridgeDestination } from '../../packages/core/entities.js';
import { formatAmount, type Action } from '../../packages/core/types.js';
async function readJson(url: string) {
  const response = await fetch(url, {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error('deBridge lookup failed (' + response.status + ').');
  return response.json();
}

// Multiple orders can originate in one Solana transaction.
export async function receipt(action: Action) {
  const { orderIds } = await readJson(
    'https://api.dln.trade/v1.0/dln/tx/' + encodeURIComponent(action.signature) + '/order-ids',
  );
  if (
    !Array.isArray(orderIds) ||
    orderIds.length > 32 ||
    !orderIds.every((id) => /^0x[0-9a-f]{64}$/i.test(id))
  )
    throw new Error('Unexpected order list from deBridge.');
  const chain = bridgeDestination(action).id;
  const matches = [];
  for (const id of orderIds) {
    const source = 'https://stats-api.dln.trade/api/Orders/' + id;
    const record = await readJson(source),
      offer = record.takeOfferWithMetadata;
    if (
      record.createdSrcEventMetadata?.transactionHash?.stringValue !== action.signature ||
      record.orderId?.stringValue?.toLowerCase() !== id.toLowerCase() ||
      !chain ||
      offer?.chainId?.stringValue !== chain ||
      !action.bridge?.recipient ||
      record.receiverDst?.stringValue?.replace(/^0x/, '').toLowerCase() !==
        action.bridge.recipient.replace(/^0x/, '').toLowerCase() ||
      (String(record.makerOrderNonce) !== action.args.nonce && orderIds.length > 1)
    )
      continue;
    const hash = record.fulfilledDstEventMetadata?.transactionHash?.stringValue;
    const amount = record.actualFulfillAmount?.stringValue;
    matches.push({
      source,
      hash: typeof hash === 'string' ? hash : '',
      amount:
        /^\d+$/.test(amount) &&
        Number.isInteger(offer.decimals) &&
        offer.decimals >= 0 &&
        offer.decimals <= 36
          ? formatAmount(amount, offer.decimals, offer.decimals) + ' ' + offer.symbol
          : null,
    });
  }
  if (matches.length !== 1)
    throw new Error('No unique order matched this instruction, network and recipient.');
  return matches[0];
}
