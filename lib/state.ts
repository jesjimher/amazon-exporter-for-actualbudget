import type { ActualConfig } from './actual';
import type { MatchProposal } from './matcher';
import type { AmazonCharge, DebugCapture, ScanCounts } from './amazon';
import { DEFAULT_MARKETPLACE_ID } from './marketplace';

/** Snapshot of both sides of the matching input, for debug export. */
export interface ScanDebug {
  /** Marketplace id the scan ran against; its currency formats the results */
  marketplace: string;
  charges: AmazonCharge[];
  credits: AmazonCharge[];
  candidates: {
    id: string;
    date: string;
    amount: number;
    payee: string;
    notes: string;
    /** Notes already carry an Amazon order ID */
    processed: boolean;
  }[];
}

export interface Settings {
  /** Amazon store id, see MARKETPLACES */
  marketplace: string;
  /** Base URL of actual-http-api, e.g. https://actual-api.example.com */
  actualUrl: string;
  apiKey: string;
  budgetSyncId: string;
  /** Only for end-to-end encrypted budgets */
  encryptionPassword: string;
  /** Accounts where Amazon charges show up (cards, bank accounts) */
  accountIds: string[];
  /** Turn multi-item charges into per-item splits (recreates the txn) */
  splitsEnabled: boolean;
  year: number | null; // null = recent orders (no year filter)
  maxDays: number;
  orderLimit: number;
}

export type SyncStatus = 'idle' | 'scanning' | 'applying' | 'done' | 'error';

export interface SyncState {
  status: SyncStatus;
  message: string;
  proposals: MatchProposal[];
  counts: ScanCounts | null;
  appliedTxnIds: string[];
  lastScanAt: string | null;
  debugCaptures: DebugCapture[];
  scanDebug: ScanDebug | null;
}

export const DEFAULT_SETTINGS: Settings = {
  marketplace: DEFAULT_MARKETPLACE_ID,
  actualUrl: '',
  apiKey: '',
  budgetSyncId: '',
  encryptionPassword: '',
  accountIds: [],
  splitsEnabled: true,
  year: null,
  maxDays: 7,
  orderLimit: 50,
};

export const DEFAULT_STATE: SyncState = {
  status: 'idle',
  message: '',
  proposals: [],
  counts: null,
  appliedTxnIds: [],
  lastScanAt: null,
  debugCaptures: [],
  scanDebug: null,
};

const SETTINGS_KEY = 'settings';
export const STATE_KEY = 'syncState';

export async function getSettings(): Promise<Settings> {
  const stored = await browser.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(stored[SETTINGS_KEY] ?? {}) };
}

export function actualConfig(settings: Settings): ActualConfig {
  return {
    baseUrl: settings.actualUrl,
    apiKey: settings.apiKey,
    budgetSyncId: settings.budgetSyncId,
    encryptionPassword: settings.encryptionPassword || undefined,
  };
}

export async function saveSettings(settings: Settings): Promise<void> {
  await browser.storage.local.set({ [SETTINGS_KEY]: settings });
}

export async function getState(): Promise<SyncState> {
  const stored = await browser.storage.local.get(STATE_KEY);
  return { ...DEFAULT_STATE, ...(stored[STATE_KEY] ?? {}) };
}

/** Matched transactions from the last scan that haven't been applied yet. */
export function pendingCount(state: SyncState): number {
  const applied = new Set(state.appliedTxnIds);
  return state.proposals.filter((p) => !applied.has(p.txnId)).length;
}

export async function setState(patch: Partial<SyncState>): Promise<SyncState> {
  const next = { ...(await getState()), ...patch };
  await browser.storage.local.set({ [STATE_KEY]: next });
  return next;
}

export type Message =
  | { type: 'scan' }
  | { type: 'apply'; txnIds: string[] };
