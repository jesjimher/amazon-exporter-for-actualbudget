/* Smoke test: run with `npm run smoke`. Exercises the transactions-page
 * parser, the invoice parser, and the matcher against synthetic fixtures
 * shaped like Amazon's markup. */
import { load } from 'cheerio/slim';
import {
  buildNextPageBody,
  findDate,
  findMoney,
  parseInvoice,
  parseTransactionKey,
  parseTransactionsPage,
} from '../lib/amazon';
import {
  buildNotes,
  buildRefundNotes,
  buildSplits,
  combineNotes,
  findOriginalTransaction,
  matchCharges,
  matchRefunds,
} from '../lib/matcher';
import type { AmazonCharge, AmazonOrder } from '../lib/amazon';
import { formatMoney, getMarketplace, marketplaceOrigins } from '../lib/marketplace';
import type { ActualTransaction } from '../lib/actual';

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) {
    console.log(`ok   ${name}`);
  } else {
    failures++;
    console.error(`FAIL ${name}`, detail ?? '');
  }
}

// --- parseTransactionsPage ---

const transactionsHtml = `
<html><body>
<form method="post" action="/cpe/yourpayments/transactions">
  <input type="hidden" name="ppw-widgetState" value="STATE_TOKEN_123" />
  <input type="hidden" name="ie" value="UTF-8" />
  <div class="apx-transaction-date-container"><span>28 de junio de 2026</span></div>
  <div class="apx-transactions-line-item-component-container">
    <div class="a-row"><span class="a-size-base-plus a-text-bold">Visa ****1234</span>
      <span class="a-size-base-plus a-text-bold">-70,32 €</span></div>
    <div class="a-row"><a class="a-link-normal" href="/gp/css/summary/edit.html?orderID=403-1111111-1111111">Pedido n.º 403-1111111-1111111</a></div>
  </div>
  <div class="apx-transactions-line-item-component-container">
    <div class="a-row"><span>Visa ****1234</span><span>-1.027,39 €</span></div>
    <div class="a-row"><a href="#">Pedido n.º 403-2222222-2222222</a></div>
  </div>
  <div class="apx-transaction-date-container"><span>25 de junio de 2026</span></div>
  <div class="apx-transactions-line-item-component-container">
    <div class="a-row"><span>Visa ****1234</span><span>12,50 €</span></div>
    <div class="a-row"><a href="#">Pedido n.º 403-3333333-3333333</a></div>
  </div>
  <span class="a-button a-button-span12">
    <input class="a-button-input" type="submit"
      name="ppw-widgetEvent:DefaultNextPageNavigationEvent:{&quot;nextPageKey&quot;:&quot;abc&quot;}" value="" />
  </span>
</form>
</body></html>`;

const $txn = load(transactionsHtml);
const page = parseTransactionsPage($txn);
check('two charges parsed', page.charges.length === 2, page.charges);
check('one credit parsed', page.credits.length === 1, page.credits);
check(
  'credit fields',
  page.credits[0]?.orderId === '403-3333333-3333333' &&
    page.credits[0]?.date === '2026-06-25' &&
    page.credits[0]?.amount === 12.5,
  page.credits[0],
);
check(
  'charge fields',
  page.charges[0]?.orderId === '403-1111111-1111111' &&
    page.charges[0]?.date === '2026-06-28' &&
    page.charges[0]?.amount === 70.32,
  page.charges[0],
);
check(
  'payment method',
  page.charges[0]?.paymentMethod.includes('1234'),
  page.charges[0]?.paymentMethod,
);
check(
  'date groups apply in order',
  page.charges[1]?.date === '2026-06-28',
  page.charges[1],
);
check('thousands separator', page.charges[1]?.amount === 1027.39, page.charges[1]);

// --- parseTransactionsPage: __NEXT_DATA__ JSON (shape captured Dec 2026) ---

const nextDataTxns = [
  {
    // Spanish UI, yet the formatted amount comes in English format
    formattedAmount: '-€49.75',
    formattedDate: '15 de diciembre de 2026',
    orderData: [
      {
        orderDisplayString: 'Pedido n.° 171-1111111-1111111',
        orderDetailsUrl: 'https://www.amazon.es/gp/css/summary/edit.html?orderID=171-1111111-1111111',
      },
    ],
    statusInfo: { status: 'Approved', label: 'Cobrado', amountDetailsStatusType: 'Charge' },
    transactionKey: 'charge|EUR|49.75|171-1111111-1111111',
    paymentMethodDisplayStringData: {
      paymentMethodName: 'ING Débito',
      paymentMethodNumber: { prefix: '••••', lastDigits: '1234' },
    },
  },
  {
    formattedAmount: '+€14.53',
    formattedDate: '14 de diciembre de 2026',
    orderData: [{ orderDisplayString: 'Pedido n.° 405-2222222-2222222' }],
    statusInfo: { status: 'Approved', label: 'Reembolsado', amountDetailsStatusType: 'Refund' },
    transactionKey: 'refund|EUR|14.530000000000001|405-2222222-2222222',
  },
  {
    // Unknown display format and no status: the key alone must be enough
    formattedAmount: '14,53 zł',
    formattedDate: '13 de diciembre de 2026',
    transactionKey: 'refund|PLN|14.53|406-3333333-3333333',
  },
];
const jsonPage = parseTransactionsPage(
  load(
    `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: {
        pageProps: {
          state: {
            transactionResponseState: {
              visibleTransactionResponse: { transactionList: nextDataTxns },
            },
          },
        },
      },
    })}</script></body></html>`,
  ),
);
check(
  'json charge from transactionKey',
  jsonPage.charges.length === 1 &&
    jsonPage.charges[0].orderId === '171-1111111-1111111' &&
    jsonPage.charges[0].amount === 49.75 &&
    jsonPage.charges[0].date === '2026-12-15' &&
    jsonPage.charges[0].paymentMethod === 'ING Débito ****1234',
  jsonPage.charges,
);
check(
  'json refunds: float noise rounded, kind from key when no status',
  jsonPage.credits.length === 2 &&
    jsonPage.credits[0].amount === 14.53 &&
    jsonPage.credits[1].orderId === '406-3333333-3333333' &&
    jsonPage.credits[1].amount === 14.53,
  jsonPage.credits,
);
check(
  'transactionKey parse',
  JSON.stringify(parseTransactionKey('charge|GBP|1234.5|D01-1234567-1234567')) ===
    JSON.stringify({ kind: 'charge', currency: 'GBP', amount: 1234.5, orderId: 'D01-1234567-1234567' }) &&
    parseTransactionKey('charge|EUR||171-1111111-1111111') === null &&
    parseTransactionKey('garbage') === null &&
    parseTransactionKey(undefined) === null,
);

// --- locale helpers ---

check('es long date', findDate('Pedido realizado el 3 de marzo de 2026') === '2026-03-03');
check('es short date', findDate('3 mar. 2026') === '2026-03-03');
check('en US date', findDate('Order placed March 3, 2026') === '2026-03-03');
check('en GB date', findDate('3 March 2026') === '2026-03-03');
check('no date', findDate('12 artículos 2026') === null);
const dateCases: [string, string][] = [
  ['de', 'Bestellt am 28. Juni 2026'],
  ['de short', '28. Juni 2026'],
  ['fr', 'Commande effectuée le 28 juin 2026'],
  ['it', '28 giugno 2026'],
  ['nl', '28 juni 2026'],
  ['pl genitive', '28 czerwca 2026'],
  ['sv', '28 juni 2026'],
  ['tr', '28 Haziran 2026'],
  ['pt-BR', '28 de junho de 2026'],
  ['ja', '注文日 2026年6月28日'],
];
for (const [name, text] of dateCases) {
  check(`date ${name}`, findDate(text) === '2026-06-28', findDate(text));
}
check('date fr 1er', findDate('1er juin 2026') === '2026-06-01', findDate('1er juin 2026'));
check('date fr abbrev', findDate('3 févr. 2026') === '2026-02-03', findDate('3 févr. 2026'));
check('date de März', findDate('3. März 2026') === '2026-03-03', findDate('3. März 2026'));
check('date tr Ağustos', findDate('3 Ağustos 2026') === '2026-08-03', findDate('3 Ağustos 2026'));
check('date es sept', findDate('3 sept. 2026') === '2026-09-03', findDate('3 sept. 2026'));
check('date earliest in text wins', findDate('3 juin 2026 / 4 de julio de 2026') === '2026-06-03');
check('money es', findMoney('Total: 1.234,56 €')?.amount === 1234.56);
check('money EUR prefix', findMoney('EUR 49,99')?.amount === 49.99);
check('money en', findMoney('€49.99')?.amount === 49.99);
check('money negative', findMoney('-12,50 €')?.negative === true);
check('money positive', findMoney('12,50 €')?.negative === false);
check('money ignores card digits', findMoney('Visa ****1234 -7,00 €')?.amount === 7);
check('money prefix sign', findMoney('-€49.75')?.amount === 49.75 && findMoney('-€49.75')?.negative === true);
check('money GBP', findMoney('£1,234.50')?.amount === 1234.5);
check('money CAD wins over $', findMoney('CA$ 12.00')?.amount === 12);
check('money USD', findMoney('Grand Total: $99.99')?.amount === 99.99);
check('money PLN space thousands', findMoney('1 234,56 zł')?.amount === 1234.56);
check('money SEK nbsp thousands', findMoney('12\u00a0345,00 kr')?.amount === 12345);
check('money fr narrow nbsp', findMoney('1\u202f027,39 €')?.amount === 1027.39);
check('money BRL', findMoney('R$ 1.234,56')?.amount === 1234.56);
check('money JPY no decimals', findMoney('￥12,345')?.amount === 12345);
check('money TRY code', findMoney('TRY 49,90')?.amount === 49.9);
check('money year before amount not merged', findMoney('junio de 2026 123,45 €')?.amount === 123.45);
check('money code needs word boundary', findMoney('PEUR 5,00')?.amount === undefined);
check(
  'marketplaces',
  getMarketplace('uk').domain === 'amazon.co.uk' &&
    getMarketplace('nope').id === 'es' &&
    marketplaceOrigins(getMarketplace('jp')).includes('https://www.amazon.co.jp/*') &&
    formatMoney(12, 'GBP') === '£12.00' &&
    formatMoney(12, 'EUR') === '€12.00',
);

const nextBody = buildNextPageBody($txn);
check('next page body built', nextBody !== null);
check(
  'next page body has widget state and event',
  (nextBody ?? '').includes('ppw-widgetState=STATE_TOKEN_123') &&
    (nextBody ?? '').includes('DefaultNextPageNavigationEvent'),
  nextBody,
);

const lastPage$ = load('<html><body><form></form></body></html>');
check('no next page on last page', buildNextPageBody(lastPage$) === null);

// --- parseInvoice: legacy print page ---

const invoiceHtml = `
<html><body>
  <b>Pedido realizado el:</b> 12 de junio de 2026<br/>
  <b>Número de pedido de Amazon.es:</b> 402-1234567-7654321
  <table>
    <tr><td><b>Artículos pedidos</b></td><td>Precio</td></tr>
    <tr><td><i>Echo Dot (5.ª generación) Altavoz inteligente</i><br/>Vendido por Amazon EU S.à r.l.</td><td>EUR 49,99</td></tr>
    <tr><td><i>Cable USB-C Anker 1,8 m (pack de 2)</i></td><td>EUR 12,99</td></tr>
  </table>
  <table>
    <tr><td>Subtotal de artículos:</td><td>EUR 62,98</td></tr>
    <tr><td>Envío:</td><td>EUR 4,41</td></tr>
    <tr><td><b>Total general:</b></td><td><b>EUR 67,39</b></td></tr>
  </table>
</body></html>`;

const order = parseInvoice(invoiceHtml, '402-1234567-7654321');
check('legacy invoice parses', order !== null);
check('legacy date', order?.date === '2026-06-12', order?.date);
check('legacy total', order?.total === 67.39, order?.total);
check('legacy items', order?.items.length === 2, order?.items);
check(
  'legacy item prices',
  order?.items[0]?.price === 49.99 && order?.items[1]?.price === 12.99,
  order?.items,
);

// --- parseInvoice: modern data-component page (captured July 2026) ---

const modernHtml = `
<html><body>
  <div class="" data-component="orderDateLabel"><span>Pedido realizado</span></div>
  <div class="" data-component="orderDate">
    <span>28 de junio de 2026 <i class="a-icon a-icon-text-separator" role="presentation"></i></span>
  </div>
  <div class="" data-component="itemTitle">
    <div class="a-row"><a class="a-link-normal" href="/dp/B09XN6MQWP?ref_=x">Bolsas de vacío para ropa, pack de 15</a></div>
  </div>
  <div class="" data-component="chargeSummary">
    <div class="a-row od-line-item-row">
      <span>Subtotal:</span><span>28,98 €</span>
    </div>
    <div class="a-row od-line-item-row">
      <span class="a-text-bold"><span>Importe total:</span></span>
      <span class="a-text-bold">
        28,98 €
      </span>
    </div>
  </div>
</body></html>`;

const modern = parseInvoice(modernHtml, '405-5256529-7477024');
check('modern invoice parses', modern !== null);
check('modern date', modern?.date === '2026-06-28', modern?.date);
check('modern total', modern?.total === 28.98, modern?.total);
check(
  'modern item',
  modern?.items[0]?.name === 'Bolsas de vacío para ropa, pack de 15',
  modern?.items,
);

// Modern page in a language with no known labels (German): total from the
// charge summary's bold row.
const germanHtml = `
<html><body>
  <div data-component="orderDate"><span>28. Juni 2026</span></div>
  <div data-component="itemTitle"><a href="/dp/B000000000">Vakuumbeutel, 15er-Pack</a></div>
  <div data-component="unitPrice"><span>24,99 €</span></div>
  <div data-component="chargeSummary">
    <div class="a-row od-line-item-row"><span>Zwischensumme:</span><span>24,99 €</span></div>
    <div class="a-row od-line-item-row"><span>Verpackung &amp; Versand:</span><span>3,99 €</span></div>
    <div class="a-row od-line-item-row">
      <span class="a-text-bold"><span>Gesamtsumme:</span></span>
      <span class="a-text-bold">28,98 €</span>
    </div>
  </div>
</body></html>`;
const german = parseInvoice(germanHtml, '302-4444444-4444444');
check(
  'unknown-language invoice: structural total',
  german?.total === 28.98 && german.items[0]?.price === 24.99,
  german,
);
check('german invoice date', german?.date === '2026-06-28', german?.date);
const undated = parseInvoice(
  germanHtml.replace(/<div data-component="orderDate">.*?<\/div>/, ''),
  '302-4444444-4444444',
);
check('invoice date is optional', undated !== null && undated.date === null, undated?.date);
check(
  'no order date: no amount fallback for the original purchase',
  undated !== null &&
    findOriginalTransaction(undated, [
      {
        id: 'x', account: 'acc1', date: '2026-06-29', amount: -2898, payee: 'p',
        payee_name: 'Amazon', imported_payee: null, notes: null, category: null,
        category_name: null, cleared: true,
      },
    ]) === null,
);

const garbage = parseInvoice('<html><body><h2>Lo sentimos</h2></body></html>', 'x');
check('unparseable invoice returns null', garbage === null);

// --- matchCharges ---

const txn = (
  id: string,
  date: string,
  amount: number,
  payee: string,
  notes: string | null = null,
  category: string | null = null,
): ActualTransaction => ({
  id,
  account: 'acc1',
  date,
  amount,
  payee: `payee-${payee}`,
  payee_name: payee,
  imported_payee: null,
  notes,
  category: category ? `cat-${category}` : null,
  category_name: category,
  cleared: true,
});

const charge = (
  orderId: string,
  date: string,
  amount: number,
): AmazonCharge => ({ orderId, date, amount, paymentMethod: 'Visa ****1234' });

const charges = [
  charge('A', '2026-06-12', 67.39),
  charge('B', '2026-06-15', 23.5),
  charge('C', '2026-06-20', 99.99),
  // split shipment: same order, two charges
  charge('D', '2026-06-22', 10.0),
  charge('D', '2026-06-23', 15.0),
];

const txns: ActualTransaction[] = [
  txn('t1', '2026-06-13', -6739, 'Amazon'),
  txn('t2', '2026-06-16', -2350, 'AMZN Mktp ES'),
  txn('t3', '2026-06-21', -9999, 'Mercadona'), // wrong payee
  txn('t4', '2026-06-14', -6739, 'Amazon', 'Echo Dot [111-1234567-7654321]'),
  txn('t5', '2026-06-23', -1000, 'Amazon'),
  txn('t6', '2026-06-24', -1500, 'Amazon'),
];

const matches = matchCharges(charges, txns);
check('four matches', matches.length === 4, matches.map((m) => m.charge.orderId));
check(
  'A matched to t1',
  matches.some((m) => m.charge.orderId === 'A' && m.txn.id === 't1'),
);
check(
  'already-processed txn (order id in notes) is skipped',
  !matches.some((m) => m.txn.id === 't4'),
);
check(
  'bank-sync notes do not block a match',
  matchCharges([charge('N', '2026-06-12', 5)], [
    txn('t12', '2026-06-14', -500, 'Pago En Www.Amazon*L86y16ea5', 'Compra con tarjeta ING'),
  ]).length === 1,
);
check(
  'existing notes are kept after ours',
  combineNotes('Echo Dot [1]', ' Compra ING ') === 'Echo Dot [1] · Compra ING' &&
    combineNotes('Echo Dot [1]', null) === 'Echo Dot [1]',
);
check(
  'C unmatched (payee filter)',
  !matches.some((m) => m.charge.orderId === 'C'),
);
check(
  'split shipment: both D charges matched',
  matches.filter((m) => m.charge.orderId === 'D').length === 2,
);

// one txn never claimed twice
const dupCharges = [charge('X', '2026-06-12', 10), charge('Y', '2026-06-12', 10)];
const oneTxn = [txn('t9', '2026-06-13', -1000, 'Amazon')];
check(
  'imported payee matches when payee is unrelated',
  matchCharges([charge('Z', '2026-06-12', 10)], [
    { ...txn('t10', '2026-06-13', -1000, 'Compras'), imported_payee: 'AMAZON.ES*AB12CD' },
  ]).length === 1,
);
check(
  'transfers are never matched',
  matchCharges([charge('Z', '2026-06-12', 10)], [
    { ...txn('t11', '2026-06-13', -1000, 'Amazon'), transfer_id: 'x' },
  ]).length === 0,
);
check('one-to-one claiming', matchCharges(dupCharges, oneTxn).length === 1);

const longMemo = buildNotes(
  Array.from({ length: 60 }, (_, i) => `Item number ${i} with a long name`),
  '111-1234567-7654321',
);
check('notes truncated', longMemo.length <= 500, longMemo.length);
check(
  'order id survives truncation',
  longMemo.endsWith(' [111-1234567-7654321]'),
  longMemo.slice(-30),
);
check(
  'short notes have order id',
  buildNotes(['Echo Dot'], '111-0000000-0000000') ===
    'Echo Dot [111-0000000-0000000]',
);

// --- refunds ---

const refundOrder: AmazonOrder = {
  id: '111-5555555-5555555',
  date: '2026-06-10',
  total: 67.39,
  items: [
    { name: 'Echo Dot', price: 49.99 },
    { name: 'Cable USB-C', price: 12.99 },
  ],
};

const refundTxns = [
  txn('r1', '2026-06-26', 4999, 'Amazon'),
  txn('r2', '2026-06-26', -4999, 'Amazon'), // outflow, must not match
];
const refundMatches = matchRefunds(
  [
    { orderId: refundOrder.id, date: '2026-06-25', amount: 49.99, paymentMethod: '' },
  ],
  refundTxns,
);
check(
  'refund matched to inflow',
  refundMatches.length === 1 && refundMatches[0].txn.id === 'r1',
  refundMatches,
);

const fullRefund = buildRefundNotes(refundOrder, 67.39, 'Electrónica', 'EUR');
check(
  'full refund notes list items and category',
  fullRefund ===
    'Refund: Echo Dot, Cable USB-C → was: Electrónica [111-5555555-5555555]',
  fullRefund,
);

const itemRefund = buildRefundNotes(refundOrder, 49.99, null, 'EUR');
check(
  'partial refund names the single price-matched item',
  itemRefund === 'Refund: Echo Dot [111-5555555-5555555]',
  itemRefund,
);

const ambiguousRefund = buildRefundNotes(refundOrder, 30.0, null, 'EUR');
check(
  'ambiguous partial refund falls back to item list',
  ambiguousRefund.startsWith('Partial refund of €67.39 order:') &&
    ambiguousRefund.includes('Echo Dot'),
  ambiguousRefund,
);

const longOrder: AmazonOrder = {
  ...refundOrder,
  items: Array.from({ length: 12 }, (_, n) => ({
    name: `Long item name number ${n} with plenty of descriptive words in it`,
    price: 5,
  })),
};
const longRefund = buildRefundNotes(longOrder, 30.0, 'Groceries', 'EUR');
check(
  'truncated refund notes keep the category tail and order ID',
  longRefund.length <= 500 &&
    longRefund.includes('…') &&
    longRefund.endsWith(' → was: Groceries [111-5555555-5555555]'),
  longRefund,
);

// --- findOriginalTransaction ---

const originalTxns = [
  txn('o1', '2026-06-11', -6739, 'Amazon', 'cosas [111-5555555-5555555]', 'Electrónica'),
  txn('o2', '2026-06-11', -6739, 'Amazon', null, 'Hogar'),
];
check(
  'original found by order id in memo',
  findOriginalTransaction(refundOrder, originalTxns)?.id === 'o1',
);
check(
  'original found by amount when no memo has the order id',
  findOriginalTransaction(refundOrder, [originalTxns[1]])?.id === 'o2',
);
check(
  'no original when nothing matches',
  findOriginalTransaction(refundOrder, [
    txn('o3', '2026-06-11', -1000, 'Amazon'),
  ]) === null,
);

// --- buildSplits ---

const splits = buildSplits(refundOrder, 67.39);
check(
  'splits: item amounts plus shipping remainder',
  splits?.length === 3 &&
    splits[0].amount === -4999 &&
    splits[1].amount === -1299 &&
    splits[2].amount === -441 &&
    splits[2].notes === 'Shipping & other charges',
  splits,
);
check(
  'splits sum to the charge',
  splits?.reduce((s, x) => s + x.amount, 0) === -6739,
);
check('no splits for single item', buildSplits({ ...refundOrder, items: [refundOrder.items[0]] }, 67.39) === null);
check('no splits when charge is not the order total', buildSplits(refundOrder, 49.99) === null);
check(
  'no splits when a price is missing',
  buildSplits(
    { ...refundOrder, items: [refundOrder.items[0], { name: 'X mystery item', price: null }] },
    67.39,
  ) === null,
);

if (failures) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nAll smoke tests passed.');
