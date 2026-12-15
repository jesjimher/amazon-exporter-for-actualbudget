import {
  AmazonSessionError,
  fetchAmazonCharges,
  fetchOrderDetails,
} from '@/lib/amazon';
import {
  buildNotes,
  buildRefundNotes,
  buildSplits,
  findOriginalTransaction,
  alreadyProcessed,
  combineNotes,
  isAmazonPayee,
  matchCharges,
  matchRefunds,
  splitSource,
  type MatchProposal,
} from '@/lib/matcher';
import {
  actualConfig,
  getSettings,
  getState,
  pendingCount,
  setState,
  STATE_KEY,
  DEFAULT_STATE,
  type Message,
  type SyncState,
} from '@/lib/state';
import {
  ActualAuthError,
  convertToSplit,
  getTransactions,
  isConfigured,
  updateNotes,
} from '@/lib/actual';
import { getMarketplace } from '@/lib/marketplace';

function errorMessage(err: unknown, amazonDomain = 'Amazon'): string {
  if (err instanceof AmazonSessionError) {
    return `Not signed in to Amazon. Open ${amazonDomain}, sign in, then scan again.`;
  }
  if (err instanceof ActualAuthError) {
    return 'actual-http-api rejected the API key. Check the connection settings in the popup.';
  }
  return err instanceof Error ? err.message : String(err);
}

async function runScan(): Promise<void> {
  const settings = await getSettings();
  const config = actualConfig(settings);
  const marketplace = getMarketplace(settings.marketplace);
  if (!isConfigured(config) || settings.accountIds.length === 0) {
    await setState({
      status: 'error',
      message: isConfigured(config)
        ? 'Pick at least one account first.'
        : 'Set up the Actual connection in the popup first.',
    });
    return;
  }

  await setState({
    status: 'scanning',
    message: 'Starting scan…',
    proposals: [],
    counts: null,
    debugCaptures: [],
  });
  try {
    const onProgress = (message: string) => void setState({ message });
    const sinceDate = settings.year
      ? `${settings.year}-01-01`
      : new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
    const untilDate = settings.year ? `${settings.year}-12-31` : undefined;

    const { charges, credits, captures } = await fetchAmazonCharges({
      marketplace,
      sinceDate,
      untilDate,
      limit: settings.orderLimit,
      onProgress,
    });

    await setState({ message: 'Fetching Actual transactions…' });
    // Look back past the scan window so a refund's original purchase (and its
    // category) is in range even when the return came weeks later.
    const actualSince = new Date(
      new Date(`${sinceDate}T12:00:00Z`).getTime() - 60 * 86_400_000,
    )
      .toISOString()
      .slice(0, 10);
    const transactions = await getTransactions(config, settings.accountIds, actualSince);

    const scanDebug = {
      marketplace: marketplace.id,
      charges,
      credits,
      candidates: transactions.filter(isAmazonPayee).map((t) => ({
        id: t.id,
        date: t.date,
        amount: t.amount,
        payee: t.payee_name ?? t.imported_payee ?? '',
        notes: t.notes ?? '',
        processed: alreadyProcessed(t),
      })),
    };

    const matches = matchCharges(charges, transactions, settings.maxDays);
    const refundMatches = matchRefunds(credits, transactions, settings.maxDays);
    const nonDigital = matches.filter((m) => !m.charge.orderId.startsWith('D0'));
    const refundsNonDigital = refundMatches.filter(
      (m) => !m.charge.orderId.startsWith('D0'),
    );
    const digitalSkipped =
      matches.length - nonDigital.length +
      (refundMatches.length - refundsNonDigital.length);

    const { orders, captures: invoiceCaptures } = await fetchOrderDetails(
      marketplace,
      [...nonDigital, ...refundsNonDigital].map((m) => m.charge.orderId),
      onProgress,
    );

    const proposals: MatchProposal[] = [];
    for (const { charge, txn } of nonDigital) {
      const order = orders.get(charge.orderId);
      if (!order) continue;
      // Never recreate a split parent or a reconciled transaction.
      const canSplit = settings.splitsEnabled && !txn.is_parent && !txn.reconciled;
      proposals.push({
        kind: 'charge',
        orderId: charge.orderId,
        orderDate: charge.date,
        orderTotal: charge.amount,
        items: order.items.map((i) => i.name),
        txnId: txn.id,
        txnDate: txn.date,
        txnPayee: txn.payee_name ?? txn.imported_payee ?? '',
        notes: combineNotes(
          buildNotes(order.items.map((i) => i.name), charge.orderId),
          txn.notes,
        ),
        splits: canSplit ? buildSplits(order, charge.amount) ?? undefined : undefined,
        source: splitSource(txn),
      });
    }
    for (const { charge: credit, txn } of refundsNonDigital) {
      const order = orders.get(credit.orderId);
      if (!order) continue;
      const original = findOriginalTransaction(order, transactions, settings.maxDays);
      proposals.push({
        kind: 'refund',
        orderId: credit.orderId,
        orderDate: credit.date,
        orderTotal: credit.amount,
        items: order.items.map((i) => i.name),
        txnId: txn.id,
        txnDate: txn.date,
        txnPayee: txn.payee_name ?? txn.imported_payee ?? '',
        notes: combineNotes(
          buildRefundNotes(
            order,
            credit.amount,
            original?.category_name ?? null,
            marketplace.currency,
          ),
          txn.notes,
        ),
        source: splitSource(txn),
      });
    }
    const invoicesUnparsed =
      nonDigital.length + refundsNonDigital.length - proposals.length;

    await setState({
      status: 'done',
      message: `Found ${charges.length} charges, matched ${proposals.length} transactions.`,
      proposals,
      counts: {
        charges: charges.length,
        credits: credits.length,
        digitalSkipped,
        invoicesUnparsed,
      },
      debugCaptures: [...captures, ...invoiceCaptures].slice(0, 3),
      scanDebug,
      lastScanAt: new Date().toISOString(),
    });
  } catch (err) {
    await setState({ status: 'error', message: errorMessage(err, marketplace.domain) });
  }
}

async function runApply(txnIds: string[]): Promise<void> {
  const settings = await getSettings();
  const config = actualConfig(settings);
  if (!isConfigured(config)) {
    await setState({
      status: 'error',
      message: 'Set up the Actual connection in the popup first.',
    });
    return;
  }
  const state = await getState();
  const toApply = state.proposals.filter((p) => txnIds.includes(p.txnId));

  await setState({ status: 'applying', message: `Writing ${toApply.length} transactions…` });
  const applied: string[] = [...state.appliedTxnIds];
  let failures = 0;
  let lastError = '';

  for (const proposal of toApply) {
    try {
      if (proposal.splits?.length) {
        await convertToSplit(config, proposal.source, proposal.notes, proposal.splits);
      } else {
        await updateNotes(config, proposal.txnId, proposal.notes);
      }
      applied.push(proposal.txnId);
      await setState({ appliedTxnIds: applied });
    } catch (err) {
      failures++;
      lastError = errorMessage(err);
      console.error('Failed to update transaction', proposal.txnId, err);
    }
  }

  await setState({
    status: failures ? 'error' : 'done',
    message: failures
      ? `Applied ${toApply.length - failures}, ${failures} failed. Last error: ${lastError}`
      : `Applied ${toApply.length} transactions.`,
  });
}

/**
 * Toolbar badge: number of matched transactions still waiting to be written
 * to Actual, "…" while working and "!" after an error.
 */
async function updateBadge(state: SyncState): Promise<void> {
  let text = '';
  let color = '#2f6fdf';
  if (state.status === 'scanning' || state.status === 'applying') {
    text = '…';
    color = '#888888';
  } else if (state.status === 'error') {
    text = '!';
    color = '#d93025';
  } else {
    const pending = pendingCount(state);
    text = pending > 0 ? (pending > 99 ? '99+' : String(pending)) : '';
  }
  await browser.action.setBadgeBackgroundColor({ color });
  await browser.action.setBadgeText({ text });
}

export default defineBackground(() => {
  void getState().then(updateBadge);
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !(STATE_KEY in changes)) return;
    const next = changes[STATE_KEY].newValue as Partial<SyncState> | undefined;
    void updateBadge({ ...DEFAULT_STATE, ...(next ?? {}) });
  });

  browser.runtime.onMessage.addListener((message: Message) => {
    if (message.type === 'scan') {
      void runScan();
    } else if (message.type === 'apply') {
      void runApply(message.txnIds);
    }
    return false;
  });
});
