import { load, type CheerioAPI } from 'cheerio/slim';
import { MARKETPLACES, marketplaceBase, type Marketplace } from './marketplace';

const TRANSACTIONS_PATH = '/cpe/yourpayments/transactions';
const ORDER_DETAILS_PATH = '/gp/css/summary/print.html';
const FETCH_TIMEOUT_MS = 10_000;
const DETAIL_CONCURRENCY = 4;
const MAX_TRANSACTION_PAGES = 25;

export function amazonLoginUrl(m: Marketplace): string {
  return `${marketplaceBase(m)}/gp/your-account/order-history`;
}

export class AmazonSessionError extends Error {}

/** A card charge from the Your Payments → Transactions page. One order can
 * produce several charges (split shipments); amounts are what actually hit
 * the card. */
export interface AmazonCharge {
  orderId: string;
  /** ISO date (YYYY-MM-DD) the charge posted */
  date: string;
  /** In the store's currency, always positive; charges and credits are
   * returned in separate lists */
  amount: number;
  paymentMethod: string;
}

export interface AmazonItem {
  name: string;
  /** Item price when the invoice shows one (VAT included in EU stores) */
  price: number | null;
}

export interface AmazonOrder {
  id: string;
  /** Order date, null when the invoice doesn't show a recognizable one. Only
   * used to find a refund's original purchase by amount. */
  date: string | null;
  total: number;
  items: AmazonItem[];
}

export interface ScanCounts {
  /** Card charges found on the transactions page */
  charges: number;
  /** Refund credits found on the transactions page */
  credits: number;
  /** Matched charges dropped because the order is digital */
  digitalSkipped: number;
  /** Matched charges dropped because the invoice could not be parsed */
  invoicesUnparsed: number;
}

/** Raw evidence of a page that could not be parsed, for debugging. */
export interface DebugCapture {
  orderId: string;
  requestedUrl: string;
  finalUrl: string;
  status: number;
  html: string;
}

interface FetchedPage {
  text: string;
  finalUrl: string;
  status: number;
}

async function fetchPage(url: string, init?: RequestInit): Promise<FetchedPage> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      ...init,
      credentials: 'include',
      signal: controller.signal,
    });
    if (res.status === 401 || res.status === 403) {
      throw new AmazonSessionError('Amazon session expired');
    }
    if (res.status !== 200) {
      throw new Error(`Amazon returned status ${res.status}`);
    }
    if (/\/ap\/signin/.test(res.url)) {
      throw new AmazonSessionError('Amazon redirected to sign-in');
    }
    return { text: await res.text(), finalUrl: res.url, status: res.status };
  } finally {
    clearTimeout(timer);
  }
}

function validateSession($: CheerioAPI): void {
  if ($('h1:contains("Sign in"), h1:contains("Iniciar sesión")').length > 0) {
    throw new AmazonSessionError('Sign in to Amazon required');
  }
}

// --- Locale helpers ---

/** Languages Amazon stores are shown in. Month names come from Intl, so
 * adding a store's language here is enough for its dates. */
const DATE_LOCALES = ['es', 'en', 'de', 'fr', 'it', 'nl', 'pl', 'sv', 'tr', 'pt'];

function normalizeMonth(word: string): string {
  return word.toLowerCase().replace(/\.$/, '');
}

/** Long and short month names, both standalone ("czerwiec") and as used
 * next to a day ("28 czerwca"), lowercase and without a trailing dot. */
function buildMonthNames(): Record<string, number> {
  // Variants Intl doesn't produce
  const names: Record<string, number> = { sept: 9, setiembre: 9 };
  for (const locale of DATE_LOCALES) {
    for (const month of ['long', 'short'] as const) {
      for (const withDay of [false, true]) {
        const format = new Intl.DateTimeFormat(
          locale,
          withDay ? { day: 'numeric', month, timeZone: 'UTC' } : { month, timeZone: 'UTC' },
        );
        for (let m = 0; m < 12; m++) {
          const part = format
            .formatToParts(new Date(Date.UTC(2026, m, 15)))
            .find((p) => p.type === 'month');
          if (part) names[normalizeMonth(part.value)] ??= m + 1;
        }
      }
    }
  }
  return names;
}

const MONTHS = buildMonthNames();

const MONTH_WORD = '(\\p{L}+)\\.?';
/** "28 de junio de 2026", "28 jun. 2026", "28. Juni 2026", "1er juin 2026",
 * "28 czerwca 2026", "June 28, 2026", "2026年6月28日". The `month` group
 * holds a month name, or its number when `numericMonth` is set. */
const DATE_PATTERNS: {
  re: RegExp;
  day: number;
  month: number;
  year: number;
  numericMonth?: boolean;
}[] = [
  { re: new RegExp(`(\\d{1,2})\\s+de\\s+${MONTH_WORD}\\s+de\\s+(\\d{4})`, 'u'), day: 1, month: 2, year: 3 },
  { re: new RegExp(`(\\d{1,2})(?:\\.|er)?\\s+${MONTH_WORD}\\s+(\\d{4})`, 'u'), day: 1, month: 2, year: 3 },
  { re: new RegExp(`${MONTH_WORD}\\s+(\\d{1,2}),\\s*(\\d{4})`, 'u'), day: 2, month: 1, year: 3 },
  {
    re: /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/u,
    day: 3,
    month: 2,
    year: 1,
    numericMonth: true,
  },
];

/** First recognizable long date in `text`, as an ISO date. */
export function findDate(text: string): string | null {
  let best: { index: number; iso: string } | null = null;
  for (const { re, day, month, year, numericMonth } of DATE_PATTERNS) {
    for (const m of text.matchAll(new RegExp(re.source, 'gu'))) {
      const mon = numericMonth ? Number(m[month]) : MONTHS[normalizeMonth(m[month])];
      const d = Number(m[day]);
      if (!mon || d < 1 || d > 31) continue;
      const iso = `${m[year]}-${String(mon).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      if (!best || m.index! < best.index) best = { index: m.index!, iso };
      break;
    }
  }
  return best?.iso ?? null;
}

/** Currency markers of every supported store, longest first so "CA$" wins
 * over "$". ISO codes are matched as whole words. */
const CURRENCY_MARKERS = [
  'R$', 'CA$', 'C$', 'MX$', 'US$', 'A$', 'AU$', 'JP¥',
  '€', '£', '$', '¥', '￥', '₺', 'zł', 'kr', 'TL',
]
  .sort((a, b) => b.length - a.length)
  .map((m) => m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const ISO_CODES = [...new Set(MARKETPLACES.map((m) => m.currency))];
const MARKER = `(?:${CURRENCY_MARKERS.join('|')}|\\b(?:${ISO_CODES.join('|')})(?![A-Za-z]))`;
/** A number: "1.234,56", "1,234.56", "1234", or grouped with spaces or
 * apostrophes ("1 234,56 zł", "1'234.50"). Never starts mid-number. */
const NUMBER = `(?<![\\d.,])(?:\\d{1,3}(?:[ \\u00a0\\u202f'’]\\d{3})+(?:[.,]\\d{1,2})?|\\d[\\d.,]*)`;

/** An amount next to its currency marker: "1.234,56 €", "EUR 49,99",
 * "-€49.75", "£12.00", "1 234,56 zł". Group 2/3 is the number; the sign is
 * captured separately so charges (-) and credits can be told apart. */
const MONEY_PATTERN = new RegExp(
  `([-−]?)\\s*(?:${MARKER}\\s*([-−]?${NUMBER})|(${NUMBER})\\s*${MARKER})`,
);

/** Parse "1.234,56", "1,234.56" or "1 234,56" (decimal separator = the one
 * followed by exactly two trailing digits). */
export function parseDecimal(raw: string): number | null {
  const m = raw
    .replace(/[ \u00a0\u202f'’]/g, '')
    .match(/^(\d[\d.,]*?)(?:[.,](\d{2}))?$/);
  if (!m) return null;
  const whole = m[1].replace(/[.,]/g, '');
  const value = parseFloat(`${whole}.${m[2] ?? '00'}`);
  return Number.isFinite(value) ? value : null;
}

/** First amount with a currency marker in `text`. `negative` is true for
 * "-12,50 €". */
export function findMoney(text: string): { amount: number; negative: boolean } | null {
  const m = MONEY_PATTERN.exec(text);
  if (!m) return null;
  let raw = m[2] ?? m[3];
  let negative = !!m[1];
  if (/^[-−]/.test(raw)) {
    negative = true;
    raw = raw.slice(1);
  }
  const amount = parseDecimal(raw.replace(/[.,]$/, ''));
  return amount === null ? null : { amount, negative };
}

const ORDER_ID_PATTERN = /((?:D\d{2}|\d{3})-\d{7}-\d{7})/;

// --- Transactions page ---

/** Amazon serves two Transactions pages, chosen per account. The classic one
 * renders rows as markup; the redesigned one embeds them as JSON in
 * __NEXT_DATA__ and pages client-side, so only its first page is readable. */
export function parseTransactionsPage($: CheerioAPI): {
  charges: AmazonCharge[];
  credits: AmazonCharge[];
} {
  return $('.apx-transactions-line-item-component-container').length > 0
    ? parseTransactionsMarkup($)
    : parseTransactionsJson($('script#__NEXT_DATA__').first().text() || '{}');
}

interface TransactionJson {
  /** Machine-readable, locale-independent: "charge|EUR|49.75|171-…" or
   * "refund|EUR|14.530000000000001|405-…" (the amount can carry float noise) */
  transactionKey?: string;
  formattedAmount?: string;
  formattedDate?: string;
  orderData?: { orderDisplayString?: string; orderDetailsUrl?: string }[];
  statusInfo?: { amountDetailsStatusType?: string };
  paymentMethodDisplayStringData?: {
    paymentMethodName?: string;
    paymentMethodNumber?: { lastDigits?: string };
  };
}

/** Split "kind|CURRENCY|amount|orderId". The amount is rounded to cents
 * because Amazon serializes it as a raw float. */
export function parseTransactionKey(
  key: string | undefined,
): { kind: string; currency: string; amount: number; orderId: string } | null {
  const parts = key?.split('|');
  if (!parts || parts.length < 4) return null;
  const orderId = key!.match(ORDER_ID_PATTERN)?.[1];
  const value = Number(parts[2]);
  if (!orderId || parts[2].trim() === '' || !Number.isFinite(value)) return null;
  return {
    kind: parts[0].toLowerCase(),
    currency: parts[1].toUpperCase(),
    amount: Math.round(Math.abs(value) * 100) / 100,
    orderId,
  };
}

function parseTransactionsJson(nextData: string): {
  charges: AmazonCharge[];
  credits: AmazonCharge[];
} {
  const charges: AmazonCharge[] = [];
  const credits: AmazonCharge[] = [];
  const list: TransactionJson[] =
    JSON.parse(nextData)?.props?.pageProps?.state?.transactionResponseState
      ?.visibleTransactionResponse?.transactionList ?? [];
  for (const t of list) {
    // Prefer the locale-independent transactionKey; the formatted strings
    // follow the UI language (and "-€49.75" shows up even in the Spanish UI).
    const key = parseTransactionKey(t.transactionKey);
    const amount =
      key?.amount ?? (t.formattedAmount ? findMoney(t.formattedAmount)?.amount : undefined);
    const date = t.formattedDate ? findDate(t.formattedDate) : null;
    const orderId =
      key?.orderId ??
      t.orderData?.[0]?.orderDetailsUrl?.match(ORDER_ID_PATTERN)?.[1] ??
      t.orderData?.[0]?.orderDisplayString?.match(ORDER_ID_PATTERN)?.[1];
    if (amount === undefined || !date || !orderId) continue;
    const isRefund = t.statusInfo?.amountDetailsStatusType
      ? t.statusInfo.amountDetailsStatusType === 'Refund'
      : key?.kind === 'refund';
    const card = t.paymentMethodDisplayStringData;
    const digits = card?.paymentMethodNumber?.lastDigits;
    (isRefund ? credits : charges).push({
      orderId,
      date,
      amount,
      paymentMethod: digits ? `${card?.paymentMethodName ?? 'Card'} ****${digits}` : '',
    });
  }
  return { charges, credits };
}

function parseTransactionsMarkup($: CheerioAPI): {
  charges: AmazonCharge[];
  credits: AmazonCharge[];
} {
  const charges: AmazonCharge[] = [];
  const credits: AmazonCharge[] = [];
  let currentDate: string | null = null;

  $(
    '.apx-transaction-date-container, .apx-transactions-line-item-component-container',
  ).each((_, el) => {
    const $el = $(el);
    if ($el.hasClass('apx-transaction-date-container')) {
      currentDate = findDate($el.text()) ?? currentDate;
      return;
    }

    const text = $el.text().replace(/\s+/g, ' ');
    // Drop the card's last four first: cheerio's text() can glue "****1234"
    // onto the amount ("****123412,50 €").
    const money = findMoney(text.replace(/\*{3,4}\s?\d{4}/g, ' '));
    // Amazon order IDs are 3-7-7 digit groups ("D01-…" for digital orders).
    const orderId =
      text.match(ORDER_ID_PATTERN)?.[1] ??
      $el.find('a[href*="orderID="]').attr('href')?.match(ORDER_ID_PATTERN)?.[1];
    if (!currentDate || !money || !orderId) return;
    (money.negative ? charges : credits).push({
      orderId,
      date: currentDate,
      amount: money.amount,
      paymentMethod:
        text.match(/([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ ]*\*{3,4}\s?\d{4})/)?.[1]?.trim() ?? '',
    });
  });

  return { charges, credits };
}

/** Serialize the widget form that drives the transaction page's "Next page"
 * button into a POST body. Returns null on the last page. */
export function buildNextPageBody($: CheerioAPI): string | null {
  const eventInput = $(
    'input[name^="ppw-widgetEvent:DefaultNextPageNavigationEvent"]',
  ).first();
  if (eventInput.length === 0) return null;
  const form = eventInput.closest('form');
  if (form.length === 0) return null;

  const params = new URLSearchParams();
  form.find('input[type="hidden"]').each((_, el) => {
    const name = $(el).attr('name');
    if (name) params.append(name, $(el).attr('value') ?? '');
  });
  params.append(eventInput.attr('name')!, eventInput.attr('value') ?? '');
  return params.toString();
}

export interface FetchChargesOptions {
  marketplace: Marketplace;
  /** Stop paginating once charges are older than this ISO date */
  sinceDate: string;
  /** Only keep charges on or before this ISO date */
  untilDate?: string;
  limit: number;
  onProgress?: (message: string) => void;
}

export async function fetchAmazonCharges({
  marketplace,
  sinceDate,
  untilDate,
  limit,
  onProgress,
}: FetchChargesOptions): Promise<{
  charges: AmazonCharge[];
  credits: AmazonCharge[];
  captures: DebugCapture[];
}> {
  const all: AmazonCharge[] = [];
  const allCredits: AmazonCharge[] = [];
  const captures: DebugCapture[] = [];
  let postBody: string | null = null;
  const transactionsUrl = `${marketplaceBase(marketplace)}${TRANSACTIONS_PATH}`;

  for (let page = 1; page <= MAX_TRANSACTION_PAGES; page++) {
    onProgress?.(`Fetching Amazon transactions page ${page}…`);
    const fetched = await fetchPage(
      transactionsUrl,
      postBody === null
        ? undefined
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: postBody,
          },
    );
    const $ = load(fetched.text);
    validateSession($);

    const parsed = parseTransactionsPage($);
    if (parsed.charges.length === 0 && parsed.credits.length === 0 && page === 1) {
      captures.push({
        orderId: '(transactions page)',
        requestedUrl: transactionsUrl,
        finalUrl: fetched.finalUrl,
        status: fetched.status,
        html: fetched.text.slice(0, 500_000),
      });
      break;
    }
    all.push(...parsed.charges);
    allCredits.push(...parsed.credits);

    const pastCutoff = [...parsed.charges, ...parsed.credits].some(
      (c) => c.date < sinceDate,
    );
    if (pastCutoff || all.length >= limit) break;
    postBody = buildNextPageBody($);
    if (!postBody) break;
  }

  const inWindow = (c: AmazonCharge) =>
    c.date >= sinceDate && (!untilDate || c.date <= untilDate);
  const charges = all.filter(inWindow).slice(0, limit);
  const credits = allCredits.filter(inWindow);
  return { charges, credits, captures };
}

// --- Order invoice (item names for the notes) ---

/** Parse the invoice / Order Details page into a structured order. Handles
 * both the modern data-component page and the legacy print invoice. Returns
 * null when any required field can't be confidently extracted. */
const ORDER_DATE_LABEL = /Pedido realizado|Fecha del pedido|Order [Pp]laced/;
/** Grand-total labels in priority order (Spanish and English UI). */
const TOTAL_LABELS = [
  /Grand Total:?/,
  /Total general:?/,
  /Importe total:?/,
  /Total del pedido:?/,
  /Total \(IVA incluido\):?/,
  /Order Total:?/,
];

export function parseInvoice(html: string, orderId: string): AmazonOrder | null {
  const $ = load(html);
  const text = $('body').text().replace(/\s+/g, ' ');

  // The date is optional: it only helps find a refund's original purchase.
  let date = findDate($('[data-component="orderDate"]').first().text());
  if (!date) {
    const label = ORDER_DATE_LABEL.exec(text);
    if (label) date = findDate(text.slice(label.index, label.index + 80));
  }

  let total: number | null = null;
  for (const label of TOTAL_LABELS) {
    const m = label.exec(text);
    if (!m) continue;
    total = findMoney(text.slice(m.index + m[0].length, m.index + m[0].length + 40))?.amount ?? null;
    if (total !== null) break;
  }
  // Labels in other languages: on the modern page the grand total is the
  // last bold amount of the charge summary.
  if (total === null) {
    const bold = $('[data-component="chargeSummary"] .a-text-bold')
      .map((_, el) => findMoney($(el).text().replace(/\s+/g, ' '))?.amount ?? null)
      .get()
      .filter((v): v is number => v !== null);
    total = bold.at(-1) ?? null;
  }
  if (total === null || total < 0) return null;

  const items: AmazonItem[] = [];
  const seen = new Set<string>();
  const pushItem = (raw: string, price: number | null = null) => {
    const name = raw.replace(/\s+/g, ' ').trim();
    if (name.length > 2 && !seen.has(name)) {
      seen.add(name);
      items.push({ name, price });
    }
  };
  const parsePrice = (raw: string): number | null => findMoney(raw)?.amount ?? null;
  // Modern page: one data-component="itemTitle" per line item; unitPrice
  // components pair up by index when both lists are the same length.
  const titles = $('[data-component="itemTitle"]');
  const prices = $('[data-component="unitPrice"]');
  titles.each((i, el) =>
    pushItem(
      $(el).text(),
      titles.length === prices.length ? parsePrice($(prices[i]).text()) : null,
    ),
  );
  // Legacy print page: italicized titles in the Items Ordered table, price in
  // the row's last cell.
  if (items.length === 0) {
    $('td i').each((_, el) =>
      pushItem(
        $(el).text(),
        parsePrice($(el).closest('tr').find('td').last().text()),
      ),
    );
  }
  if (items.length === 0) {
    $('a[href*="/gp/product/"], a[href*="/dp/"]').each((_, el) =>
      pushItem($(el).text()),
    );
  }
  if (items.length === 0) return null;

  return { id: orderId, date, total, items };
}

async function fetchInvoice(
  marketplace: Marketplace,
  orderId: string,
): Promise<{ order: AmazonOrder | null; capture: DebugCapture | null }> {
  const requestedUrl = `${marketplaceBase(marketplace)}${ORDER_DETAILS_PATH}?orderID=${orderId}`;
  const page = await fetchPage(requestedUrl);
  const $ = load(page.text);
  const order =
    $('h2:contains("We\'re sorry!"), h2:contains("Lo sentimos")').length > 0
      ? null
      : parseInvoice(page.text, orderId);
  const capture: DebugCapture | null = order
    ? null
    : {
        orderId,
        requestedUrl,
        finalUrl: page.finalUrl,
        status: page.status,
        html: page.text.slice(0, 500_000),
      };
  return { order, capture };
}

async function mapWithConcurrency<T, R>(
  inputs: T[],
  limit: number,
  fn: (input: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(inputs.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, inputs.length) },
    async () => {
      while (next < inputs.length) {
        const i = next++;
        results[i] = await fn(inputs[i]);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

/** Fetch and parse invoices for the given order IDs. Returns a map of
 * orderId → order (absent when unparseable) plus debug captures for
 * failures. */
export async function fetchOrderDetails(
  marketplace: Marketplace,
  orderIds: string[],
  onProgress?: (message: string) => void,
): Promise<{ orders: Map<string, AmazonOrder>; captures: DebugCapture[] }> {
  const unique = [...new Set(orderIds)];
  onProgress?.(`Fetching ${unique.length} order invoices…`);
  const results = await mapWithConcurrency(unique, DETAIL_CONCURRENCY, (id) =>
    fetchInvoice(marketplace, id).catch(() => ({ order: null, capture: null })),
  );
  const orders = new Map<string, AmazonOrder>();
  const captures: DebugCapture[] = [];
  for (const r of results) {
    if (r.order) orders.set(r.order.id, r.order);
    else if (r.capture) captures.push(r.capture);
  }
  return { orders, captures };
}
