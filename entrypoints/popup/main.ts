import { amazonLoginUrl } from '@/lib/amazon';
import {
  getAccounts,
  isConfigured,
  serverOriginPattern,
  type ActualAccount,
} from '@/lib/actual';
import {
  MARKETPLACES,
  formatMoney,
  getMarketplace,
  marketplaceOrigins,
} from '@/lib/marketplace';
import {
  actualConfig,
  getSettings,
  getState,
  saveSettings,
  type Settings,
  type SyncState,
} from '@/lib/state';

const PRIVACY_URL =
  'https://github.com/jesjimher/amazon-exporter-for-actualbudget/blob/main/PRIVACY.md';
const KOFI_URL = 'https://ko-fi.com/K5K82CH6K0';

const app = document.getElementById('app')!;

let settings: Settings;
let state: SyncState;
let accounts: ActualAccount[] = [];
let actualConnected = false;
let editingConnection = false;
let editingSettings = false;
let editingAmazon = false;
let amazonError = '';
let amazonGranted = false;
let connectionError = '';
/** False until the first connection attempt finishes, to avoid a flash of "set up first". */
let connectionChecked = false;

/** Same page, opened in a tab (`?tab`) instead of the toolbar popup. */
const inTab = new URLSearchParams(location.search).has('tab');
if (inTab) document.body.classList.add('tab');

/**
 * Connection fields typed but not saved yet. The popup closes as soon as it
 * loses focus (e.g. to copy the API key from elsewhere), so they're kept in
 * session storage: in memory only, cleared when the browser quits.
 */
type ConnectionDraft = Pick<
  Settings,
  'actualUrl' | 'apiKey' | 'budgetSyncId' | 'encryptionPassword'
>;
const DRAFT_KEY = 'connectionDraft';
let draft: ConnectionDraft | null = null;

async function loadDraft(): Promise<void> {
  const stored = await browser.storage.session.get(DRAFT_KEY);
  draft = (stored[DRAFT_KEY] as ConnectionDraft | undefined) ?? null;
  if (draft) editingConnection = true;
}

function saveDraft(next: ConnectionDraft): void {
  draft = next;
  void browser.storage.session.set({ [DRAFT_KEY]: next });
}

function clearDraft(): void {
  draft = null;
  void browser.storage.session.remove(DRAFT_KEY);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

function marketplace() {
  return getMarketplace(settings.marketplace);
}

/** Results are shown in the currency of the store they were scanned from. */
function money(amount: number): string {
  return formatMoney(
    amount,
    getMarketplace(state.scanDebug?.marketplace ?? settings.marketplace).currency,
  );
}

async function loadAccounts(): Promise<void> {
  connectionError = '';
  accounts = [];
  actualConnected = false;
  const config = actualConfig(settings);
  if (!isConfigured(config)) return;
  const pattern = serverOriginPattern(config.baseUrl)!;
  if (!(await browser.permissions.contains({ origins: [pattern] }))) {
    connectionError = 'Missing permission to reach the server. Click "Save and connect".';
    return;
  }
  try {
    accounts = (await getAccounts(config)).filter((a) => !a.closed);
    actualConnected = true;
  } catch (err) {
    connectionError = `Could not connect to actual-http-api: ${
      err instanceof Error ? err.message : String(err)
    }`;
  }
}

function textField(
  label: string,
  value: string,
  type: 'text' | 'password' | 'url',
  placeholder = '',
): [HTMLLabelElement, HTMLInputElement] {
  const input = el('input', { type, value, placeholder, spellcheck: false });
  return [el('label', {}, [label, input]), input];
}

function renderConnection(): HTMLElement {
  if (actualConnected && !editingConnection) {
    const editBtn = el('button', { textContent: 'Edit connection' });
    editBtn.addEventListener('click', () => {
      editingConnection = true;
      render();
    });
    return el('section', {}, [
      el('div', {}, [
        'Connected to Actual. ',
        el('span', { className: 'muted' }, [settings.actualUrl]),
      ]),
      editBtn,
    ]);
  }

  const values: ConnectionDraft = draft ?? {
    actualUrl: settings.actualUrl,
    apiKey: settings.apiKey,
    budgetSyncId: settings.budgetSyncId,
    encryptionPassword: settings.encryptionPassword,
  };
  const [urlLabel, urlInput] = textField(
    'actual-http-api URL',
    values.actualUrl,
    'url',
    'https://actual-api.example.com',
  );
  const [keyLabel, keyInput] = textField('API key', values.apiKey, 'password');
  const [syncLabel, syncInput] = textField(
    'Budget Sync ID',
    values.budgetSyncId,
    'text',
    'Actual → Settings → Advanced',
  );
  const [pwLabel, pwInput] = textField(
    'Encryption password (optional)',
    values.encryptionPassword,
    'password',
  );

  for (const input of [urlInput, keyInput, syncInput, pwInput]) {
    input.addEventListener('input', () =>
      saveDraft({
        actualUrl: urlInput.value,
        apiKey: keyInput.value,
        budgetSyncId: syncInput.value,
        encryptionPassword: pwInput.value,
      }),
    );
  }

  const saveBtn = el('button', { className: 'primary', textContent: 'Save and connect' });
  saveBtn.addEventListener('click', async () => {
    const pattern = serverOriginPattern(urlInput.value);
    if (!pattern) {
      connectionError = 'Invalid URL (must start with http:// or https://).';
      render();
      return;
    }
    // Must run first, inside the click's user gesture.
    const granted = await browser.permissions.request({ origins: [pattern] });
    if (!granted) {
      connectionError = 'Cannot connect without permission to reach the server.';
      render();
      return;
    }
    settings.actualUrl = urlInput.value.trim();
    settings.apiKey = keyInput.value.trim();
    settings.budgetSyncId = syncInput.value.trim();
    settings.encryptionPassword = pwInput.value;
    await saveSettings(settings);
    clearDraft();
    await loadAccounts();
    if (actualConnected) editingConnection = false;
    render();
  });

  return el('section', {}, [
    el('div', {}, ['Connect to your actual-http-api server.']),
    urlLabel,
    keyLabel,
    syncLabel,
    pwLabel,
    saveBtn,
    ...(connectionError ? [el('div', { className: 'status error' }, [connectionError])] : []),
  ]);
}

function settingsSummary(): string {
  const n = settings.accountIds.filter((id) => accounts.some((a) => a.id === id)).length;
  return [
    `${n} account${n === 1 ? '' : 's'}`,
    settings.year === null ? 'recent orders' : `orders from ${settings.year}`,
    `max ${settings.orderLimit}`,
    settings.splitsEnabled ? 'splits on' : 'splits off',
  ].join(' · ');
}

function renderSettings(): HTMLElement | null {
  if (!actualConnected) return null;

  // Collapsed by default, like the connection box. Without any account picked
  // a scan can't run, so stay open until one is.
  if (!editingSettings && settings.accountIds.length > 0) {
    const settingsBtn = el('button', { textContent: 'Settings' });
    settingsBtn.addEventListener('click', () => {
      editingSettings = true;
      render();
    });
    return el('section', {}, [
      el('div', { className: 'muted' }, [settingsSummary()]),
      settingsBtn,
    ]);
  }

  const accountList = el('div', { className: 'accounts' });
  for (const a of accounts) {
    const box = el('input', {
      type: 'checkbox',
      checked: settings.accountIds.includes(a.id),
    });
    box.addEventListener('change', async () => {
      settings.accountIds = box.checked
        ? [...new Set([...settings.accountIds, a.id])]
        : settings.accountIds.filter((id) => id !== a.id);
      await saveSettings(settings);
      render();
    });
    accountList.append(
      el('label', { className: 'check' }, [
        box,
        a.name + (a.offbudget ? ' (off budget)' : ''),
      ]),
    );
  }

  const currentYear = new Date().getFullYear();
  const yearSelect = el('select');
  yearSelect.append(
    el('option', { value: '', textContent: 'Recent orders', selected: settings.year === null }),
  );
  for (let y = currentYear; y >= currentYear - 4; y--) {
    yearSelect.append(
      el('option', { value: String(y), textContent: String(y), selected: settings.year === y }),
    );
  }
  yearSelect.addEventListener('change', async () => {
    settings.year = yearSelect.value ? Number(yearSelect.value) : null;
    await saveSettings(settings);
  });

  const limitInput = el('input', {
    type: 'number',
    min: '1',
    max: '200',
    value: String(settings.orderLimit),
  });
  limitInput.addEventListener('change', async () => {
    const n = parseInt(limitInput.value, 10);
    if (Number.isFinite(n) && n > 0) {
      settings.orderLimit = Math.min(n, 200);
      await saveSettings(settings);
    }
  });

  const splitsBox = el('input', { type: 'checkbox', checked: settings.splitsEnabled });
  splitsBox.addEventListener('change', async () => {
    settings.splitsEnabled = splitsBox.checked;
    await saveSettings(settings);
  });

  const doneBtn = el('button', {
    textContent: 'Done',
    disabled: settings.accountIds.length === 0,
  });
  doneBtn.addEventListener('click', () => {
    editingSettings = false;
    render();
  });

  return el('section', {}, [
    el('label', {}, ['Accounts where Amazon charges show up', accountList]),
    el('div', { className: 'row' }, [
      el('label', {}, ['Orders from', yearSelect]),
      el('label', {}, ['Max orders', limitInput]),
    ]),
    el('label', { className: 'check' }, [
      splitsBox,
      'Split multi-item orders per item',
    ]),
    doneBtn,
  ]);
}

function renderAmazon(): HTMLElement {
  const store = marketplace();
  if (amazonGranted && !editingAmazon) {
    const editBtn = el('button', { textContent: 'Edit connection' });
    editBtn.addEventListener('click', () => {
      editingAmazon = true;
      render();
    });
    return el('section', {}, [
      el('div', {}, [
        `Connected to ${store.domain}. `,
        el('span', { className: 'muted' }, ['Stay signed in to it in this browser.']),
      ]),
      editBtn,
    ]);
  }

  // The pick is only saved once access to that store is granted.
  const storeSelect = el('select');
  for (const m of MARKETPLACES) {
    storeSelect.append(
      el('option', { value: m.id, textContent: m.domain, selected: m.id === store.id }),
    );
  }
  const connectBtn = el('button', { className: 'primary', textContent: 'Connect Amazon' });
  connectBtn.addEventListener('click', async () => {
    const picked = getMarketplace(storeSelect.value);
    // Must run first, inside the click's user gesture.
    const granted = await browser.permissions.request({ origins: marketplaceOrigins(picked) });
    if (!granted) {
      amazonError = `Cannot read your orders without access to ${picked.domain}.`;
      render();
      return;
    }
    amazonError = '';
    const changed = picked.id !== settings.marketplace || !amazonGranted;
    settings.marketplace = picked.id;
    await saveSettings(settings);
    amazonGranted = true;
    editingAmazon = false;
    render();
    if (changed) await browser.tabs.create({ url: amazonLoginUrl(picked) });
  });
  return el('section', {}, [
    el('div', {}, ['Pick your Amazon store and grant access to read its order history.']),
    el('label', {}, ['Amazon store', storeSelect]),
    connectBtn,
    ...(amazonError ? [el('div', { className: 'status error' }, [amazonError])] : []),
  ]);
}

function renderSync(): HTMLElement {
  const busy = state.status === 'scanning' || state.status === 'applying';
  const ready = amazonGranted && actualConnected && settings.accountIds.length > 0;

  if (!ready) {
    if (!connectionChecked) {
      return el('section', {}, [el('div', { className: 'muted' }, ['Connecting to Actual…'])]);
    }
    const missing: string[] = [];
    if (!actualConnected) missing.push('connect to Actual');
    else if (settings.accountIds.length === 0) missing.push('pick at least one account');
    if (!amazonGranted) missing.push('grant Amazon access');
    return el('section', {}, [
      el('div', {}, [`Before scanning, ${missing.join(' and ')} below.`]),
    ]);
  }

  const scanBtn = el('button', {
    className: 'primary',
    textContent: busy ? 'Working…' : 'Scan (dry run)',
    disabled: busy,
  });
  scanBtn.addEventListener('click', () => {
    void browser.runtime.sendMessage({ type: 'scan' });
  });

  const pending = state.proposals.filter((p) => !state.appliedTxnIds.includes(p.txnId));
  const applyBtn = el('button', {
    textContent: `Apply ${pending.length} to Actual`,
    disabled: busy || pending.length === 0,
  });
  applyBtn.addEventListener('click', () => {
    void browser.runtime.sendMessage({
      type: 'apply',
      txnIds: pending.map((p) => p.txnId),
    });
  });

  const children: (Node | string)[] = [el('div', { className: 'row actions' }, [scanBtn, applyBtn])];

  if (state.message) {
    children.push(
      el('div', {
        className: `status${state.status === 'error' ? ' error' : ''}`,
        textContent: state.message,
      }),
    );
  }

  if (state.counts) {
    const { charges, credits, digitalSkipped, invoicesUnparsed } = state.counts;
    const parts = [`${charges} card charges found`];
    if (credits) parts.push(`${credits} refunds found`);
    if (digitalSkipped) parts.push(`${digitalSkipped} digital orders skipped`);
    if (invoicesUnparsed) parts.push(`${invoicesUnparsed} invoices could not be parsed`);
    children.push(el('div', { className: 'muted' }, [parts.join(' · ')]));
  }

  if (state.scanDebug) {
    const found = [
      ...state.scanDebug.charges.map((c) => ({ ...c, kind: 'charge' as const })),
      ...state.scanDebug.credits.map((c) => ({ ...c, kind: 'refund' as const })),
    ].sort((a, b) => b.date.localeCompare(a.date));
    const rows = found.map((c) => {
      const matched = state.proposals.some(
        (p) =>
          p.kind === c.kind &&
          p.orderId === c.orderId &&
          p.orderDate === c.date &&
          Math.abs(p.orderTotal - c.amount) < 0.005,
      );
      // Applied earlier: our notes carry the order ID, so the matcher skips
      // that transaction. The amount check tells split-shipment charges apart.
      const wantCents = (c.kind === 'refund' ? 1 : -1) * Math.round(c.amount * 100);
      const inActual =
        !matched &&
        state.scanDebug!.candidates.some(
          (t) => t.processed && t.amount === wantCents && t.notes.includes(`[${c.orderId}]`),
        );
      const status = c.orderId.startsWith('D0')
        ? 'digital, skipped'
        : matched
          ? 'matched'
          : inActual
            ? 'already in Actual'
            : 'no matching transaction';
      return el('li', { className: matched || inActual ? '' : 'muted' }, [
        `${c.date} · ${c.kind === 'refund' ? '+' : '−'}${money(c.amount)} · ${c.orderId} · ${status}`,
      ]);
    });
    children.push(
      el('details', {}, [
        el('summary', {}, [`Amazon charges and refunds found (${found.length})`]),
        el('ul', { className: 'proposal-splits' }, rows),
      ]),
    );
  }

  if (state.proposals.length > 0) {
    const list = el('ul', { className: 'proposals' });
    for (const p of state.proposals) {
      const applied = state.appliedTxnIds.includes(p.txnId);
      const body = el('div', { className: 'proposal-body' }, [
        el('div', { className: 'proposal-title' }, [
          `${money(p.orderTotal)} · ${p.kind === 'refund' ? 'refunded' : 'charged'} ${p.orderDate} → txn ${p.txnDate}${p.splits ? ` · split ×${p.splits.length}` : ''}${applied ? ' · applied ✓' : ''}`,
        ]),
        el('div', { className: 'proposal-memo' }, [p.notes]),
      ]);
      if (p.splits) {
        body.append(
          el(
            'ul',
            { className: 'proposal-splits' },
            p.splits.map((s) =>
              el('li', {}, [`${money(-s.amount / 100)} · ${s.notes}`]),
            ),
          ),
        );
      }
      list.append(el('li', { className: applied ? 'applied' : '' }, [body]));
    }
    children.push(list);
  }

  return el('section', {}, children);
}

function renderDebug(): HTMLElement | null {
  if (state.debugCaptures.length === 0 && !state.scanDebug) return null;
  const exportBtn = el('button', { textContent: 'Export scan debug data' });
  exportBtn.addEventListener('click', () => {
    const payload = { captures: state.debugCaptures, scanDebug: state.scanDebug };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'actual-amazon-debug.json';
    a.click();
    URL.revokeObjectURL(a.href);
  });
  return el('section', {}, [
    el('div', {}, [
      'Debug ',
      el('span', { className: 'muted' }, ['· for reporting parser problems']),
    ]),
    exportBtn,
  ]);
}

function renderFooter(): HTMLElement {
  return el('footer', { className: 'muted' }, [
    el('div', {}, [
      'Unofficial project, not affiliated with Actual Budget or Amazon.',
    ]),
    el('div', { className: 'footer-links' }, [
      el('a', { href: PRIVACY_URL, target: '_blank', rel: 'noopener', textContent: 'Privacy policy' }),
      el('a', { href: KOFI_URL, target: '_blank', rel: 'noopener', textContent: '☕ Buy me a coffee' }),
    ]),
  ]);
}

function renderHeader(): HTMLElement {
  const title = el('h1', { textContent: 'Amazon Exporter for Actual Budget' });
  if (inTab) return title;
  // A tab stays open while you switch windows to copy keys and IDs.
  const tabBtn = el('button', { className: 'link', textContent: 'Open in a tab ↗' });
  tabBtn.addEventListener('click', async () => {
    await browser.tabs.create({ url: browser.runtime.getURL('/popup.html?tab') });
    window.close();
  });
  return el('header', {}, [title, tabBtn]);
}

function render(): void {
  const sections = [
    renderHeader(),
    renderSync(),
    renderConnection(),
    renderAmazon(),
    renderSettings(),
    renderDebug(),
    renderFooter(),
  ].filter((x): x is HTMLElement => x !== null);
  app.replaceChildren(...sections);
}

browser.storage.onChanged.addListener(async (changes, area) => {
  if (area === 'local' && changes.syncState) {
    state = await getState();
    render();
  }
});

(async () => {
  [settings, state] = await Promise.all([getSettings(), getState(), loadDraft()]);
  amazonGranted = await browser.permissions.contains({
    origins: marketplaceOrigins(marketplace()),
  });
  render();
  await loadAccounts();
  connectionChecked = true;
  render();
})();
