/** Amazon stores the extension can read. Pure data and helpers (no browser
 * APIs), so wxt.config.ts can import it to build the manifest. */
export interface Marketplace {
  id: string;
  /** Bare domain, e.g. "amazon.es" */
  domain: string;
  /** ISO 4217 code of the store's currency */
  currency: string;
}

export const MARKETPLACES: readonly Marketplace[] = [
  { id: 'es', domain: 'amazon.es', currency: 'EUR' },
  { id: 'de', domain: 'amazon.de', currency: 'EUR' },
  { id: 'fr', domain: 'amazon.fr', currency: 'EUR' },
  { id: 'it', domain: 'amazon.it', currency: 'EUR' },
  { id: 'nl', domain: 'amazon.nl', currency: 'EUR' },
  { id: 'be', domain: 'amazon.com.be', currency: 'EUR' },
  { id: 'ie', domain: 'amazon.ie', currency: 'EUR' },
  { id: 'uk', domain: 'amazon.co.uk', currency: 'GBP' },
  { id: 'pl', domain: 'amazon.pl', currency: 'PLN' },
  { id: 'se', domain: 'amazon.se', currency: 'SEK' },
  { id: 'tr', domain: 'amazon.com.tr', currency: 'TRY' },
  { id: 'us', domain: 'amazon.com', currency: 'USD' },
  { id: 'ca', domain: 'amazon.ca', currency: 'CAD' },
  { id: 'mx', domain: 'amazon.com.mx', currency: 'MXN' },
  { id: 'br', domain: 'amazon.com.br', currency: 'BRL' },
  { id: 'au', domain: 'amazon.com.au', currency: 'AUD' },
  { id: 'jp', domain: 'amazon.co.jp', currency: 'JPY' },
];

export const DEFAULT_MARKETPLACE_ID = 'es';

export function getMarketplace(id: string | undefined): Marketplace {
  return (
    MARKETPLACES.find((m) => m.id === id) ??
    MARKETPLACES.find((m) => m.id === DEFAULT_MARKETPLACE_ID)!
  );
}

export function marketplaceBase(m: Marketplace): string {
  return `https://www.${m.domain}`;
}

/** Host permission patterns for one store. */
export function marketplaceOrigins(m: Marketplace): string[] {
  return [`https://www.${m.domain}/*`, `https://${m.domain}/*`];
}

/** Every store's patterns, declared as optional host permissions. */
export const ALL_MARKETPLACE_ORIGINS = MARKETPLACES.flatMap(marketplaceOrigins);

/** Format an amount in the store's currency, English notation ("€67.39",
 * "£12.00", "¥1,234"). */
export function formatMoney(amount: number, currency: string): string {
  return new Intl.NumberFormat('en-IE', { style: 'currency', currency }).format(amount);
}
