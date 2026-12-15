# CLAUDE.md

Chrome extension (WXT + TypeScript, MV3) that matches **Amazon** charges and refunds to **Actual Budget** transactions and adds item-name notes, refund attribution and per-item splits. Forked from `jparavisini/amazon-exporter-for-ynab`, with YNAB replaced by Actual. Built and tested on amazon.es; the other stores in `lib/marketplace.ts` are experimental (no real captures yet, US/CA sales tax not handled).

The UI, status messages, the notes written to Actual and the docs are **in English** (the user's choice). The parser understands Amazon pages in any of the stores' languages.

## Commands

- `npm run smoke`: parser/matcher tests (`scripts/smoke.ts`, synthetic fixtures). Run after any change in `lib/`.
- `npm run typecheck`: `tsc --noEmit`, strict mode.
- `npm run build`: builds `.output/chrome-mv3` for loading unpacked. `npm run dev` gives auto-reload.
- `npx tsx scripts/parse-captures.ts <actual-amazon-debug.json>`: run `parseInvoice` against real pages exported from the popup. It accepts the popup export (`{ captures, scanDebug }`) or a bare array.

CI (`.github/workflows/ci.yml`) runs smoke, typecheck and build. A `v*` tag publishes the zip to a GitHub Release, with that version's `CHANGELOG.md` section as notes (the release fails if the section is missing).

## Architecture

- `lib/marketplace.ts`: supported stores (`id`, `domain`, `currency`), their host-permission patterns and `formatMoney`. Pure module: `wxt.config.ts` imports it to declare every store in `optional_host_permissions`; the popup requests only the picked one (`Settings.marketplace`).
- `lib/amazon.ts`: fetching (session cookies, from the service worker) and cheerio parsing of the transactions page (`/cpe/yourpayments/transactions`, as markup or `__NEXT_DATA__` JSON) and of invoices (`/gp/css/summary/print.html`). This is **the fragile part**. The helpers `findDate`, `findMoney` and `parseDecimal` handle dates in every store language (`28 de junio de 2026`, `June 28, 2026`, `28. Juni 2026`, `28 czerwca 2026`, `2026年6月28日`; month names are generated with `Intl` for `DATE_LOCALES`) and amounts in any supported currency (`1.234,56 €`, `EUR 49,99`, `-€49.75`, `£12.00`, `1 234,56 zł`). Card last-4 digits are stripped before amount parsing, because `text()` can glue `****1234` onto the amount.
  - Prefer structure over translated text. In the JSON page, `transactionKey` (`charge|EUR|49.75|<order id>`) gives kind, currency, amount and order ID independently of the UI language; only `formattedDate` still needs text parsing. On invoices, the total falls back to the last bold amount in `data-component="chargeSummary"` when no known label matches, and the order date is optional (it only feeds the refund fallback in `findOriginalTransaction`).
- `lib/matcher.ts`: one-to-one matching with these rules:
  - exact amount, within a -1 to +N day window;
  - payee `/amazon|amzn/i`, checked in `payee_name` or `imported_payee`;
  - transfers are excluded;
  - transactions whose notes already carry `[order-id]` (`alreadyProcessed`) are skipped. Other existing notes don't block a match, because bank sync (ING) fills notes on every transaction.

  It also builds the notes, refund notes and splits. Ours go first, existing notes after (`combineNotes`).
- `lib/actual.ts`: REST client for [actual-http-api](https://github.com/jhonderson/actual-http-api). It sends the `x-api-key` header, and `budget-encryption-password` when set. Routes are `/v1/budgets/{syncId}/...`.
- `lib/state.ts`: `Settings` and `SyncState` in `browser.storage.local`. `actualConfig()` builds the client config.
- `scripts/third-party-licenses.ts`: Vite plugin, wired in `wxt.config.ts`, that writes `THIRD_PARTY_LICENSES.txt` into the build with the license of every npm package actually bundled.
- `entrypoints/background.ts`: `runScan` (dry run, produces `MatchProposal[]` plus `scanDebug`) and `runApply`.
- `entrypoints/popup/main.ts`: plain-DOM UI. Covers the connection, account selection, scan/apply, the list of found Amazon charges with their match status, and the debug export.

## Key assumptions and decisions

- Actual has **no REST API**: `@actual-app/api` is a Node library and can't run in the extension. Everything goes through actual-http-api, which the user hosts.
- Actual amounts are **integer cents** in any currency, with outflows negative. Amazon amounts are parsed in the store's currency (`number`). Use `amountToOutflowCents` to convert. Results are formatted with the currency of the store the scan ran against (`scanDebug.marketplace`).
- The API returns `payee` and `category` as IDs. `getTransactions` resolves them to `payee_name` and `category_name` and drops split children.
- `PATCH /transactions/{id}` **does not accept `subtransactions`**. A split is therefore two calls:
  1. `POST` a new split transaction, keeping `imported_id`, `imported_payee`, `cleared`, date and payee;
  2. `DELETE` the original.

  Never split `reconciled` or `is_parent` transactions. This flow still needs verifying against a real server, especially that bank sync doesn't duplicate.
- Permissions: the Amazon stores and the Actual server are optional host permissions, requested at runtime. For the server the extension requests `protocol://hostname/*`, because match patterns can't contain a port. With host permission, service-worker fetches aren't subject to CORS.
- Scanning is always a dry run: nothing is written until Apply. Re-scanning is idempotent thanks to the order ID in the notes. Proposals store their final notes text, so re-scan after changing note wording.
- EU store prices include VAT, so the tolerance for attributing a partial refund to one item is small (`REFUND_TOLERANCE_RATE`).

## Fixing the parser

1. In the popup, click "Export scan debug data" (it includes the HTML of pages that failed to parse).
2. Run `npx tsx scripts/parse-captures.ts ~/Downloads/actual-amazon-debug.json`.
3. Adjust the selectors and regexes in `lib/amazon.ts`, and pin the case, anonymized, as a fixture in `scripts/smoke.ts`.

## Conventions

- Strict TypeScript. No backend, no analytics, and no new dependencies without a reason.
- Conventional commits (`feat:`, `fix:`, `docs:`, `chore:`). **Never commit unless the user asks.** They review changes first.
- Keep README.md and PRIVACY.md up to date whenever what data is read or where it's sent changes.
