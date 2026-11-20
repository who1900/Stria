import { addressWarnings, warningStatus } from '../../../packages/core/address-warnings';
import { accountLabel, labelRole, bridgeDestination } from '../../../packages/core/entities';
import { incidentAddress, modelAllocations } from '../../../packages/core/incidents';
import {
  formatAmount,
  ordered,
  short,
  type Event,
  type Snapshot,
} from '../../../packages/core/types';

export function paymentReport(snapshot: Snapshot, eventId: string) {
  const transactions = ordered(snapshot.transactions);
  const paymentIndex = transactions.findIndex((tx) => tx.events.some((e) => e.id === eventId));
  const payment = transactions[paymentIndex]?.events.find((e) => e.id === eventId);
  if (!payment) throw new Error('The selected payment is missing from the saved revision.');
  const events = transactions.flatMap((tx) => tx.events);
  const originIndex = events.findIndex((e) => e.id === snapshot.rootEventId);
  const origin = events[originIndex];
  const estimates = modelAllocations(snapshot, payment);
  const doc = document.implementation.createHTMLDocument(snapshot.title);
  doc.documentElement.lang = 'en';
  function element<K extends keyof HTMLElementTagNameMap>(
    parent: HTMLElement,
    tag: K,
    text?: string,
  ) {
    const node = doc.createElement(tag);
    if (text !== undefined) node.textContent = text;
    parent.append(node);
    return node;
  }
  const charset = element(doc.head, 'meta');
  charset.setAttribute('charset', 'utf-8');
  const viewport = element(doc.head, 'meta');
  viewport.name = 'viewport';
  viewport.content = 'width=device-width, initial-scale=1';
  element(
    doc.head,
    'style',
    `
    *{box-sizing:border-box}html{color:#25261f;background:#f5f2e9;font:16px/1.5 system-ui,sans-serif}
    body{max-width:780px;margin:auto;padding:clamp(18px,5vw,55px)}header{border-top:3px solid #a43e25;padding-top:12px}
    h1,h2,.amount{font-family:Georgia,serif;font-weight:400;line-height:1.14}h1{font-size:clamp(28px,5vw,44px);margin:18px 0}
    h2{margin:28px 0 8px}p{margin:6px 0}.amount{font-size:36px;margin:2px 0 8px}small,summary{color:#565747}
    a{color:#833721;text-underline-offset:3px}code{overflow-wrap:anywhere}section,article{border-top:1px solid #ccc8bb;margin-top:18px}
    table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}td,th{padding:8px 4px;text-align:left;border-bottom:1px solid #ccc8bb}
    td:last-child{text-align:right;font-family:monospace}details{margin:8px 0}summary{cursor:pointer}article h3{font-size:16px;margin:12px 0 3px}
    .flow{margin:20px 0 0;border-block:1px solid #898879;padding:12px 0}
    .flow figcaption{font:22px Georgia,serif}.flow figcaption small{display:block;font:13px/1.5 system-ui,sans-serif;margin-top:4px}
    .flow ol{list-style:none;margin:0;padding:0}.flow li{break-inside:avoid;border-top:1px solid #d5d1c6}
    .flow li a{display:block;padding:6px 0;color:inherit;text-decoration:none;font-variant-numeric:tabular-nums}
    .flow li a:hover strong{text-decoration:underline}.flow li strong,.flow li small{display:block}
    .flow li small,.lanes{font:12px/1.45 system-ui,sans-serif}.flow .selected strong{color:#833721}
    .lanes,.track{display:grid;grid-template-columns:repeat(var(--n),minmax(0,1fr));align-items:center;text-align:center}
    .lanes{margin-top:12px;padding:5px 0}.track{height:12px}
    .arrow{position:relative;border-top:1px solid currentColor;margin:0 calc(50% / var(--span));color:#833721}
    .arrow::before,.arrow::after{position:absolute;top:0;transform:translateY(-50%);font:14px/1 Arial}
    .arrow::before{content:"●";left:-4px}.arrow::after{content:"▶";right:-4px}
    .arrow.back::before{content:"◀"}.arrow.back::after{content:"●"}
    .flow + section{margin:0;border:0}h2,figcaption{break-after:avoid}
    @media screen and (max-width:540px){.track,.lanes{display:none}.flow ol{margin-top:10px;border-left:2px solid #aa725d;padding-left:12px}.flow li a{padding:7px 0}td:last-child{overflow-wrap:anywhere}th,td{padding:6px 3px}}
    @page{margin:15mm}
    @media print{.flow li a{padding:2px 0}.track{height:9px}.flow .lanes{margin-top:6px}h1{margin:12px 0}h2{margin:16px 0 6px}td,th{padding:5px 4px}}
    @media print{html{background:white;font-size:10pt}body{padding:0}article,tr,table{break-inside:avoid}summary{display:none}.ledger{break-before:page}.flow{margin-top:10px}.flow a{color:inherit}footer{overflow-wrap:anywhere}}
  `,
  );
  const main = element(doc.body, 'main'),
    header = element(main, 'header');
  element(header, 'small', 'Stria  /  Solana Mainnet  /  Revision ' + snapshot.revision);
  element(header, 'h1', snapshot.title);
  const amount = (e: Event, raw = e.amount) =>
    formatAmount(raw, e.asset.decimals, e.asset.decimals) + ' ' + e.asset.symbol;
  const address = (e: Event, side: 'source' | 'target') =>
    (side === 'source' ? e.sourceOwner : e.targetOwner) ?? e[side];
  element(
    header,
    'small',
    payment.kind === 'transfer' ? 'Observed payment' : 'Observed ' + payment.kind,
  );
  element(header, 'p', amount(payment)).className = 'amount';
  element(
    header,
    'code',
    short(address(payment, 'source')) + ' → ' + short(address(payment, 'target')),
  );
  if (payment.time !== null) element(header, 'p', new Date(payment.time * 1000).toUTCString());
  if (origin) {
    const line = element(
      header,
      'p',
      'Attribution source · ' + amount(origin, snapshot.rootAmount) + ' · ',
    );
    element(
      line,
      'a',
      short(address(origin, 'source')) + ' → ' + short(address(origin, 'target')),
    ).href = 'https://solscan.io/tx/' + encodeURIComponent(origin.signature);
    element(
      header,
      'small',
      snapshot.model +
        ' · research window ' +
        snapshot.days +
        ' days · calculation ' +
        (snapshot.calculationVersion ?? 'legacy-unversioned'),
    );
  }
  for (const receipt of snapshot.authorEvidence ?? [])
    element(
      header,
      'p',
      'Imported author record · revision ' +
        receipt.revision +
        ' · ' +
        receipt.calculation +
        ' · ' +
        receipt.coverage.filter((c) => c.status === 'complete').length +
        ' complete intervals reported by author. Independently completed here: ' +
        snapshot.coverage.filter((c) => c.status === 'complete').length +
        '.',
    );
  const paymentPosition = events.findIndex((e) => e.id === payment.id);
  if (payment.kind === 'transfer') {
    const start = originIndex >= 0 && originIndex <= paymentPosition ? originIndex : 0;
    const interval = events.slice(start, paymentPosition + 1);
    // Walk backwards: an earlier credit can fund a later debit. Retain other
    // debits of a relevant account because they change its available balance.
    const accountKey = (account: string, asset: string) => JSON.stringify([account, asset]);
    const needed = new Set([accountKey(payment.source, payment.asset.id)]);
    const inputsForOutput = new Map(
      transactions.flatMap((tx) =>
        tx.actions.flatMap((action) =>
          (action.swap?.output ?? []).map((id) => [id, action.swap!.input] as const),
        ),
      ),
    );
    const neededInputs = new Set<string>();
    const movements = interval
      .filter((e) => e.kind !== 'fee')
      .reverse()
      .filter((e) => {
        const source = accountKey(e.source, e.asset.id),
          target = accountKey(e.target, e.asset.id);
        const upstream = needed.has(target) || neededInputs.has(e.id) || e.id === payment.id;
        if (upstream) {
          needed.add(source);
          for (const id of inputsForOutput.get(e.id) ?? []) neededInputs.add(id);
        }
        return upstream || needed.has(source) || e.id === origin?.id;
      })
      .reverse();
    const flow = element(main, 'figure');
    flow.className = 'flow';
    const caption = element(flow, 'figcaption', 'Route to the selected payment');
    element(
      caption,
      'small',
      'Arrows show recorded movements in order, including other flows that affected the balance.',
    );
    const wallets = [
      ...new Set(movements.flatMap((e) => [address(e, 'source'), address(e, 'target')])),
    ];
    const drawLanes = wallets.length >= 2 && wallets.length <= 6;
    if (drawLanes) {
      flow.style.setProperty('--n', String(wallets.length));
      const lanes = element(flow, 'div');
      lanes.className = 'lanes';
      lanes.setAttribute('aria-hidden', 'true');
      for (const wallet of wallets) element(lanes, 'span', short(wallet)).title = wallet;
    }
    const list = element(flow, 'ol');
    const previous = new Map<string, number>();
    for (const [i, e] of movements.entries()) {
      const from = address(e, 'source'),
        to = address(e, 'target');
      const opposite =
        e.source !== e.target
          ? previous.get(JSON.stringify([e.target, e.source, e.asset.id]))
          : undefined;
      const roles = [
        e.id === origin?.id ? 'Origin transfer' : '',
        e.id === eventId ? 'Selected payment' : '',
        opposite !== undefined ? 'Back to sender of step ' + opposite : '',
      ].filter(Boolean);
      const step = element(list, 'li');
      if (e.id === eventId) step.className = 'selected';
      const link = element(step, 'a');
      link.href = '#tx-' + e.signature;
      element(
        link,
        'strong',
        i + 1 + '. ' + amount(e) + (roles.length ? ' · ' + roles.join(' · ') : ''),
      );
      element(
        link,
        'small',
        short(from) + ' → ' + short(to) + (e.kind !== 'transfer' ? ' · ' + e.kind : ''),
      );
      if (drawLanes && from !== to) {
        const left = wallets.indexOf(from),
          right = wallets.indexOf(to);
        const track = element(link, 'div');
        track.className = 'track';
        track.setAttribute('aria-hidden', 'true');
        const arrow = element(track, 'span');
        arrow.className = left < right ? 'arrow' : 'arrow back';
        arrow.style.gridColumn = Math.min(left, right) + 1 + ' / ' + (Math.max(left, right) + 2);
        arrow.style.setProperty('--span', String(Math.abs(left - right) + 1));
      }
      if (e.kind === 'transfer')
        previous.set(JSON.stringify([e.source, e.target, e.asset.id]), i + 1);
    }
  }
  const attribution = element(main, 'section');
  element(
    attribution,
    'h2',
    origin
      ? 'Estimated from the selected ' +
          origin.kind +
          ' (' +
          amount(origin, snapshot.rootAmount) +
          ')'
      : 'Source of funds',
  );
  if (estimates) {
    element(
      attribution,
      'p',
      'Each model estimates how much of the observed amount came from the selected source. The spending rule determines how mixed funds are allocated.',
    );
    const table = element(attribution, 'table');
    const head = element(element(table, 'thead'), 'tr');
    for (const name of ['Model', 'Spending rule', 'Estimate']) element(head, 'th', name);
    const body = element(table, 'tbody');
    for (const { model, allocation } of estimates) {
      const row = element(body, 'tr');
      element(row, 'th', model);
      element(
        row,
        'td',
        { LIFO: 'Newest funds first', FIFO: 'Oldest funds first', HAIRCUT: 'Proportional share' }[
          model
        ],
      );
      element(row, 'td', amount(payment, allocation!.amount));
    }
    if (new Set(estimates.map((v) => v.allocation!.amount)).size > 1) {
      const receipt = events
        .slice(
          originIndex + 1,
          events.findIndex((e) => e.id === payment.id),
        )
        .reverse()
        .find(
          (e) =>
            e.kind === 'transfer' &&
            e.target === payment.source &&
            e.source !== e.target &&
            e.asset.id === payment.asset.id,
        );
      if (receipt) {
        const note = element(attribution, 'p', 'Before this payment, the sender also ');
        element(note, 'a', 'received ' + amount(receipt)).href = '#tx-' + receipt.signature;
        note.append('. The three rules allocate mixed funds differently.');
      }
    }
    for (const reason of new Set(
      estimates
        .filter((v) => v.allocation?.status === 'uncertain')
        .map((v) => v.allocation?.reason || 'The recorded evidence is incomplete.'),
    ))
      element(attribution, 'p', 'Uncertainty · ' + reason);
  } else
    element(
      attribution,
      'p',
      origin
        ? 'This event is outside the calculated attribution interval.'
        : 'No source was selected for tracing in this revision.',
    );
  const ledger = element(main, 'section');
  ledger.className = 'ledger';
  element(ledger, 'h2', 'Transaction evidence');
  element(
    ledger,
    'p',
    'Recorded transactions in calculation order through the selected payment. Each signature opens the public transaction on Solscan.',
  );
  for (const tx of transactions.slice(0, paymentIndex + 1)) {
    const article = element(ledger, 'article');
    article.id = 'tx-' + tx.signature;
    const events =
      tx.signature === payment.signature
        ? tx.events.slice(0, tx.events.findIndex((e) => e.id === payment.id) + 1)
        : tx.events;
    const roles: string[] = [];
    if (origin && events.some((e) => e.id === origin.id))
      roles.push('Selected source · ' + origin.kind);
    if (tx.signature === payment.signature) roles.push('Selected payment');
    const movement = events.find(
      (e) =>
        e.kind === 'transfer' &&
        e.asset.id === payment.asset.id &&
        (e.target === payment.source || e.source === payment.source),
    );
    if (!roles.length && movement)
      roles.push(
        movement.source === payment.source
          ? 'Earlier outflow from sender'
          : 'Earlier receipt by sender',
      );
    element(
      article,
      'h3',
      roles.join(' · ') || (tx.failed ? 'Failed transaction' : 'Recorded transaction'),
    );
    for (const e of events.filter((e) => e.kind !== 'fee' || e.id === eventId)) {
      element(
        article,
        'p',
        e.kind +
          ' · ' +
          amount(e) +
          ' · ' +
          short(address(e, 'source')) +
          ' → ' +
          short(address(e, 'target')),
      );
    }
    element(
      article,
      'small',
      'Slot ' + tx.slot + ' · Network fee ' + formatAmount(tx.fee, 9, 9) + ' SOL',
    );
    const line = element(article, 'p'),
      link = element(line, 'a', tx.signature);
    link.href = 'https://solscan.io/tx/' + encodeURIComponent(tx.signature);
    link.style.overflowWrap = 'anywhere';
    const detail = element(article, 'details');
    element(detail, 'summary', 'Accounts, balances and source');
    element(detail, 'p', tx.source);
    const participants = new Set(
      events.flatMap((e) => [address(e, 'source'), address(e, 'target')]),
    );
    for (const program of tx.instructionPrograms ?? []) participants.add(program);
    for (const event of events) participants.add(event.asset.mint);
    for (const participant of participants) {
      const incident = incidentAddress(participant);
      if (incident) {
        const line = element(article, 'p', participant + ' · ' + incident.role + ' · ');
        element(line, 'a', incident.name + ' · ' + incident.publisher).href = incident.source;
      }
      for (const w of addressWarnings(participant, snapshot.addressWarnings)) {
        const warning = element(article, 'p', participant + ' · ');
        element(
          warning,
          'a',
          warningStatus[w.status] + ' · ' + w.title + ' · ' + w.publisher,
        ).href = w.source;
      }
      const label = accountLabel(snapshot, participant);
      if (!label) continue;
      const line = element(detail, 'p');
      element(line, 'a', label.label + ' � ' + labelRole(label)).href = label.source;
      element(line, 'small', ' ' + participant);
      for (const ref of label.references ?? []) {
        element(line, 'br');
        element(line, 'a', ref.label + ' � ' + ref.role).href = ref.source;
      }
    }
    for (const action of tx.actions.filter(
      (a) =>
        a.bridge &&
        !tx.failed &&
        (tx.signature !== payment.signature || events.some((e) => e.actionId === a.id)),
    )) {
      const dest = bridgeDestination(action);
      element(
        article,
        'p',
        action.protocol + ' · Solana → ' + dest.name + ' · destination receipt unverified',
      );
      if (dest.source) element(article, 'a', 'Protocol network IDs').href = dest.source;
    }
    for (const b of tx.balances)
      element(
        detail,
        'p',
        b.account +
          ' · ' +
          formatAmount(b.pre, b.asset.decimals, b.asset.decimals) +
          ' → ' +
          formatAmount(b.post, b.asset.decimals, b.asset.decimals) +
          ' ' +
          b.asset.symbol,
      ).style.overflowWrap = 'anywhere';
    for (const warning of tx.warnings) element(detail, 'p', warning);
  }
  if (snapshot.comments.length) {
    const section = element(main, 'section');
    element(section, 'h2', 'Investigator notes');
    for (const note of snapshot.comments) {
      const box = element(section, 'article');
      element(box, 'strong', note.kind ?? 'Investigator note');
      element(box, 'p', note.text);
      const e = snapshot.transactions.flatMap((t) => t.events).find((e) => e.id === note.eventId);
      if (e)
        element(box, 'a', e.signature + ' · instruction ' + e.path).href =
          'https://explorer.solana.com/tx/' + encodeURIComponent(e.signature);
    }
  }
  element(main, 'footer', 'Investigation ' + snapshot.id + ' · revision ' + snapshot.revision);
  return '<!doctype html>\n' + doc.documentElement.outerHTML;
}
