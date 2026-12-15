import type { AmazonCharge, AmazonOrder } from './amazon';
import {
  eurosToOutflowCents,
  type ActualSplit,
  type ActualTransaction,
  type SplitSource,
} from './actual';

/** Actual imposes no notes limit; this just keeps notes readable. */
const NOTES_MAX_LENGTH = 500;
const AMAZON_PAYEE_PATTERN = /amazon|amzn/i;
/** amazon.es prices include VAT, so a refunded item's amount is its price
 * plus at most a small rounding/shipping difference. */
const REFUND_TOLERANCE_RATE = 0.02;

const euro = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' });
export function formatEuros(amount: number): string {
  return euro.format(amount);
}

export interface MatchProposal {
  kind: 'charge' | 'refund';
  orderId: string;
  orderDate: string; // charge/credit date
  orderTotal: number; // charge/credit amount, euros
  items: string[];
  txnId: string;
  txnDate: string;
  txnPayee: string;
  notes: string;
  /** When present, applying also turns the transaction into a split */
  splits?: ActualSplit[];
  /** Snapshot of the transaction, needed to recreate it as a split */
  source: SplitSource;
}

export interface ChargeMatch {
  charge: AmazonCharge;
  txn: ActualTransaction;
}

const ORDER_ID_IN_NOTES = /\[(?:D\d{2}|\d{3})-\d{7}-\d{7}\]/;

/** Notes written by this extension always end in "[<order id>]". */
export function alreadyProcessed(t: ActualTransaction): boolean {
  return ORDER_ID_IN_NOTES.test(t.notes ?? '');
}

/** Our notes first, then whatever the transaction already had (bank sync
 * often fills notes), so nothing is lost. */
export function combineNotes(ours: string, existing: string | null): string {
  const prev = existing?.trim();
  return prev ? `${ours} · ${prev}` : ours;
}

export function isAmazonPayee(t: ActualTransaction): boolean {
  return AMAZON_PAYEE_PATTERN.test(`${t.payee_name ?? ''} ${t.imported_payee ?? ''}`);
}

/** Append `tail` and the order ID and cap the length. Only the body is
 * truncated when over; the tail and the order ID always survive. */
function withOrderId(body: string, orderId: string, tail = ''): string {
  const suffix = `${tail} [${orderId}]`;
  const max = NOTES_MAX_LENGTH - suffix.length;
  if (body.length > max) {
    body = body.slice(0, max - 1) + '…';
  }
  return body + suffix;
}

export function buildNotes(items: string[], orderId: string): string {
  return withOrderId(items.join(', '), orderId);
}

/** Notes for a refund credit. Names the returned item when the refund covers
 * the whole order or the amount singles out one item; otherwise lists the
 * order's items so the category is still recoverable. */
export function buildRefundNotes(
  order: AmazonOrder,
  refundAmount: number,
  originalCategory: string | null,
): string {
  const names = order.items.map((i) => i.name);
  let body: string;
  if (Math.abs(refundAmount - order.total) <= 0.01) {
    body = `Refund: ${names.join(', ')}`;
  } else {
    const priced = order.items.filter(
      (i) =>
        i.price !== null &&
        refundAmount >= i.price - 0.01 &&
        refundAmount <= i.price * (1 + REFUND_TOLERANCE_RATE) + 0.02,
    );
    body =
      priced.length === 1
        ? `Refund: ${priced[0].name}`
        : `Partial refund of ${formatEuros(order.total)} order: ${names.join(', ')}`;
  }
  // The category tail is how the original purchase's category is recovered, so truncation never cuts it.
  return withOrderId(body, order.id, originalCategory ? ` → was: ${originalCategory}` : '');
}

/** Per-item splits for a charge, plus a shipping/adjustment remainder. Only
 * when the charge covers the whole order and every item has a parsed price;
 * returns null otherwise (split shipments and unpriced invoices stay
 * notes-only). */
export function buildSplits(
  order: AmazonOrder,
  chargeAmount: number,
): ActualSplit[] | null {
  if (order.items.length < 2) return null;
  if (Math.abs(chargeAmount - order.total) > 0.01) return null;
  if (order.items.some((i) => i.price === null)) return null;

  const splits: ActualSplit[] = order.items.map((i) => ({
    amount: eurosToOutflowCents(i.price!),
    notes: i.name.length > NOTES_MAX_LENGTH ? i.name.slice(0, NOTES_MAX_LENGTH) : i.name,
  }));
  const remainder =
    eurosToOutflowCents(chargeAmount) - splits.reduce((sum, s) => sum + s.amount, 0);
  if (remainder > 0) return null; // item prices exceed the charge: discount/promo, don't guess
  if (remainder < 0) splits.push({ amount: remainder, notes: 'Shipping & other charges' });
  return splits;
}

function daysBetween(a: string, b: string): number {
  return (new Date(b).getTime() - new Date(a).getTime()) / 86_400_000;
}

/**
 * One-to-one matching of Amazon amounts to Actual transactions by exact
 * amount within a date window. Transactions whose notes already carry an
 * Amazon order ID (i.e. already processed), and transfers, are left alone;
 * other existing notes (e.g. written by bank sync) do not block a match. Ambiguity resolves to the closest date; each
 * transaction is claimed once. `sign` selects outflows (-1, charges) or
 * inflows (1, refunds).
 */
function matchByAmount(
  entries: AmazonCharge[],
  transactions: ActualTransaction[],
  maxDaysAfter: number,
  sign: -1 | 1,
): ChargeMatch[] {
  const candidates = transactions.filter(
    (t) =>
      Math.sign(t.amount) === sign &&
      !t.transfer_id &&
      isAmazonPayee(t) &&
      !alreadyProcessed(t),
  );

  const claimed = new Set<string>();
  const matches: ChargeMatch[] = [];

  for (const entry of [...entries].sort((a, b) => a.date.localeCompare(b.date))) {
    const wantAmount = sign * Math.round(entry.amount * 100);
    const found = candidates
      .filter((t) => {
        if (claimed.has(t.id) || t.amount !== wantAmount) return false;
        const diff = daysBetween(entry.date, t.date);
        return diff >= -1 && diff <= maxDaysAfter;
      })
      .sort(
        (a, b) =>
          Math.abs(daysBetween(entry.date, a.date)) -
          Math.abs(daysBetween(entry.date, b.date)),
      );

    const txn = found[0];
    if (!txn) continue;
    claimed.add(txn.id);
    matches.push({ charge: entry, txn });
  }

  return matches;
}

export function matchCharges(
  charges: AmazonCharge[],
  transactions: ActualTransaction[],
  maxDaysAfterCharge = 7,
): ChargeMatch[] {
  return matchByAmount(charges, transactions, maxDaysAfterCharge, -1);
}

export function matchRefunds(
  credits: AmazonCharge[],
  transactions: ActualTransaction[],
  maxDaysAfterCredit = 7,
): ChargeMatch[] {
  return matchByAmount(credits, transactions, maxDaysAfterCredit, 1);
}

/** Find the Actual transaction for the original purchase of an order, to
 * recover its category for refund notes. Prefers notes containing the order
 * ID (notes we write include it); falls back to exact order-total amount
 * near the order date, when the invoice showed one. */
export function findOriginalTransaction(
  order: AmazonOrder,
  transactions: ActualTransaction[],
  maxDaysAfterCharge = 7,
): ActualTransaction | null {
  const outflows = transactions.filter((t) => t.amount < 0);
  const byNotes = outflows.find((t) => t.notes?.includes(order.id));
  if (byNotes) return byNotes;

  const orderDate = order.date;
  if (!orderDate) return null;
  const wantAmount = eurosToOutflowCents(order.total);
  const byAmount = outflows
    .filter((t) => {
      if (t.amount !== wantAmount) return false;
      if (!isAmazonPayee(t)) return false;
      const diff = daysBetween(orderDate, t.date);
      return diff >= -1 && diff <= maxDaysAfterCharge;
    })
    .sort(
      (a, b) =>
        Math.abs(daysBetween(orderDate, a.date)) -
        Math.abs(daysBetween(orderDate, b.date)),
    );
  return byAmount[0] ?? null;
}

export function splitSource(t: ActualTransaction): SplitSource {
  return {
    id: t.id,
    account: t.account,
    date: t.date,
    amount: t.amount,
    payee: t.payee,
    imported_payee: t.imported_payee,
    imported_id: t.imported_id ?? null,
    cleared: t.cleared,
    category: t.category,
  };
}
