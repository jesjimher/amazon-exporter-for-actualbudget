/** Client for actual-http-api (https://github.com/jhonderson/actual-http-api),
 * a self-hosted REST wrapper around @actual-app/api. Actual Budget itself has
 * no REST API: its official API is a Node library that syncs the whole budget
 * locally, which cannot run inside an extension. */

export class ActualAuthError extends Error {}

export interface ActualConfig {
  /** Base URL of actual-http-api, with or without the trailing /v1 */
  baseUrl: string;
  apiKey: string;
  /** Budget "Sync ID" (Actual → Settings → Advanced settings) */
  budgetSyncId: string;
  /** Only for end-to-end encrypted budgets */
  encryptionPassword?: string;
}

export interface ActualAccount {
  id: string;
  name: string;
  offbudget: boolean;
  closed: boolean;
}

export interface ActualTransaction {
  id: string;
  account: string;
  date: string; // YYYY-MM-DD
  amount: number; // integer cents, outflow negative
  payee: string | null; // payee id
  /** Resolved from the payee list (not part of the API response) */
  payee_name: string | null;
  imported_payee: string | null;
  notes: string | null;
  category: string | null; // category id
  /** Resolved from the category list (not part of the API response) */
  category_name: string | null;
  cleared: boolean;
  reconciled?: boolean;
  imported_id?: string | null;
  transfer_id?: string | null;
  is_parent?: boolean;
  is_child?: boolean;
  subtransactions?: { id: string }[];
}

/** A subtransaction to create when turning a transaction into a split.
 * Amounts are integer cents and must sum to the transaction amount. */
export interface ActualSplit {
  amount: number;
  notes: string;
}

export function apiBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  return /\/v1$/.test(trimmed) ? trimmed : `${trimmed}/v1`;
}

/** Host-permission pattern for the configured server. Match patterns cannot
 * carry a port; a host pattern covers every port on that host. */
export function serverOriginPattern(baseUrl: string): string | null {
  try {
    const url = new URL(baseUrl.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return `${url.protocol}//${url.hostname}/*`;
  } catch {
    return null;
  }
}

export function isConfigured(config: ActualConfig): boolean {
  return (
    serverOriginPattern(config.baseUrl) !== null &&
    !!config.apiKey.trim() &&
    !!config.budgetSyncId.trim()
  );
}

async function request<T>(
  config: ActualConfig,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const headers: Record<string, string> = {
    'x-api-key': config.apiKey.trim(),
    'Content-Type': 'application/json',
  };
  if (config.encryptionPassword) {
    headers['budget-encryption-password'] = config.encryptionPassword;
  }
  const url =
    `${apiBaseUrl(config.baseUrl)}/budgets/` +
    `${encodeURIComponent(config.budgetSyncId.trim())}${path}`;
  const res = await fetch(url, {
    ...init,
    headers: { ...headers, ...(init?.headers as Record<string, string>) },
  });
  if (res.status === 401 || res.status === 403) {
    throw new ActualAuthError(`actual-http-api rejected the API key (${res.status})`);
  }
  if (!res.ok) {
    throw new Error(`actual-http-api error ${res.status}: ${await res.text()}`);
  }
  return (await res.json()) as T;
}

export async function getAccounts(config: ActualConfig): Promise<ActualAccount[]> {
  const { data } = await request<{ data: ActualAccount[] }>(config, '/accounts');
  return data.map(({ id, name, offbudget, closed }) => ({
    id,
    name,
    offbudget: !!offbudget,
    closed: !!closed,
  }));
}

async function getNameMap(config: ActualConfig, path: string): Promise<Map<string, string>> {
  const { data } = await request<{ data: { id: string; name: string }[] }>(config, path);
  return new Map(data.map((x) => [x.id, x.name]));
}

type RawTransaction = Omit<ActualTransaction, 'payee_name' | 'category_name'>;

/** Top-level transactions (split parents included, children dropped) of the
 * given accounts since `sinceDate`, with payee and category names resolved. */
export async function getTransactions(
  config: ActualConfig,
  accountIds: string[],
  sinceDate: string,
): Promise<ActualTransaction[]> {
  const [payees, categories] = await Promise.all([
    getNameMap(config, '/payees'),
    getNameMap(config, '/categories'),
  ]);
  const out: ActualTransaction[] = [];
  for (const accountId of accountIds) {
    const { data } = await request<{ data: RawTransaction[] }>(
      config,
      `/accounts/${encodeURIComponent(accountId)}/transactions?since_date=${sinceDate}`,
    );
    for (const t of data) {
      if (t.is_child) continue;
      out.push({
        ...t,
        account: t.account ?? accountId,
        notes: t.notes ?? null,
        imported_payee: t.imported_payee ?? null,
        payee_name: (t.payee && payees.get(t.payee)) || null,
        category_name: (t.category && categories.get(t.category)) || null,
      });
    }
  }
  return out;
}

export async function updateNotes(
  config: ActualConfig,
  transactionId: string,
  notes: string,
): Promise<void> {
  await request(config, `/transactions/${encodeURIComponent(transactionId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ transaction: { notes } }),
  });
}

/** Fields of the original transaction needed to recreate it as a split. */
export type SplitSource = Pick<
  ActualTransaction,
  | 'id'
  | 'account'
  | 'date'
  | 'amount'
  | 'payee'
  | 'imported_payee'
  | 'imported_id'
  | 'cleared'
  | 'category'
>;

/** Turn a transaction into a split. actual-http-api's PATCH does not accept
 * subtransactions, so the split is created as a new transaction (keeping
 * date, amount, payee, cleared state and imported_id so bank sync still
 * deduplicates it) and the original is deleted afterwards. Each child keeps
 * the original category as a starting point. */
export async function convertToSplit(
  config: ActualConfig,
  source: SplitSource,
  notes: string,
  splits: ActualSplit[],
): Promise<void> {
  const sum = splits.reduce((s, x) => s + x.amount, 0);
  if (sum !== source.amount) {
    throw new Error(`Splits sum to ${sum} but the transaction is ${source.amount}`);
  }
  await request(config, `/accounts/${encodeURIComponent(source.account)}/transactions`, {
    method: 'POST',
    body: JSON.stringify({
      learnCategories: false,
      runTransfers: false,
      transaction: {
        account: source.account,
        date: source.date,
        amount: source.amount,
        payee: source.payee,
        imported_payee: source.imported_payee ?? undefined,
        imported_id: source.imported_id ?? undefined,
        cleared: source.cleared,
        notes,
        subtransactions: splits.map((s) => ({
          amount: s.amount,
          notes: s.notes,
          category: source.category ?? undefined,
        })),
      },
    }),
  });
  await request(config, `/transactions/${encodeURIComponent(source.id)}`, {
    method: 'DELETE',
  });
}

/** Convert a positive amount to Actual outflow cents (negative). Actual
 * stores every currency as an integer with two implied decimals. */
export function amountToOutflowCents(amount: number): number {
  return -Math.round(amount * 100);
}
