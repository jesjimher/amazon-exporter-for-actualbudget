# Amazon Exporter for Actual Budget

Chrome extension that matches your **Amazon** order history to your [Actual Budget](https://actualbudget.org/) transactions and enriches them with what you actually bought.

Built and tested on **amazon.es**. Other Amazon stores (amazon.de, .fr, .it, .co.uk, .com, .co.jp and more) can be picked in the popup but are **experimental**: they haven't been tested against real accounts yet. In stores whose prices exclude sales tax (US, Canada), refunds may not be attributed to a single item and the tax ends up in the splits' "Shipping & other charges" line. Reports with the popup's debug export are welcome.

Forked from [amazon-exporter-for-ynab](https://github.com/jparavisini/amazon-exporter-for-ynab) by Joe Paravisini and adapted to Actual Budget and Amazon Spain.

Amazon charges land in Actual as an amount and an "Amazon" payee, nothing else. This extension fills the gap:

- **Item-name notes.** Each matched charge gets notes listing the order's items, with the Amazon order ID appended for easy lookup: `Echo Dot (5th Gen) [402-1234567-7654321]`. Existing notes (for example, the ones bank sync writes) are kept after ours.
- **Refund attribution.** Refund credits are matched to inflows. A full-order refund lists the returned items. A partial refund names the single item whose price fits the amount, or lists all of the order's items when no single item fits. When the original purchase can be found, its category is noted (`→ was: Electronics`) so you know where to apply the refund.
- **Per-item splits.** Multi-item charges can be turned into split transactions: one subtransaction per item at its price, plus a "Shipping & other charges" remainder. Splits are only proposed when the charge covers the whole order and every item price was parsed. Otherwise the transaction only gets notes. Splits can be turned off in the popup.

Everything runs in the extension. Your data goes to exactly two places: the Amazon store you pick (your existing login session) and your own actual-http-api server.

## Requirement: actual-http-api

Actual Budget has no REST API. Its official API (`@actual-app/api`) is a Node library that downloads the whole budget locally, and it cannot run inside a browser extension. So the extension talks to [actual-http-api](https://github.com/jhonderson/actual-http-api), a small service you deploy next to your Actual server that exposes a REST API protected by an API key.

Example `docker-compose.yml`, alongside an existing Actual server:

```yaml
services:
  actual-http-api:
    image: jhonderson/actual-http-api:latest
    restart: unless-stopped
    ports:
      - "5007:5007"
    environment:
      ACTUAL_SERVER_URL: http://actual-server:5006   # your Actual server
      ACTUAL_SERVER_PASSWORD: your-actual-password
      API_KEY: a-long-random-key                     # e.g. `openssl rand -hex 32`
    volumes:
      - ./actual-http-api-data:/data
```

`API_KEY` is a value you choose yourself. The extension needs the same value. Anyone holding it has full read/write access to your budget, so if you expose actual-http-api outside your local network, put it behind HTTPS (a reverse proxy).

## Install

```bash
npm install
npm run build
```

Open `chrome://extensions`, enable Developer mode, click "Load unpacked", and select `.output/chrome-mv3`. After later rebuilds, click the reload icon on the extension's card. There's no need to load it again.

Alternatively, download the `-chrome.zip` from the Releases page (built when a `v*` tag is pushed) and load it unpacked the same way.

## Setup

In the popup (or click "Open in a tab ↗" to do it in a tab, which stays open while you switch windows to copy keys and IDs; the popup also remembers unsaved fields if it closes):

1. Enter the **actual-http-api URL** (e.g. `https://actual-api.example.com` or `http://192.168.1.10:5007`), the **API key**, the budget's **Sync ID** (in Actual: Settings → Show advanced settings → Sync ID) and, if the budget uses end-to-end encryption, its **encryption password**. Click "Save and connect". Chrome asks for permission to reach that server.
2. Tick the **accounts** where Amazon charges show up (cards, checking account…).
3. Pick your **Amazon store** and click "Connect Amazon" to grant read access to it, and make sure you're signed in.
4. Click "Scan (dry run)", review the proposed notes and splits, then click "Apply".

## How it works

1. **Reads your Amazon charges.** The background service worker fetches `/cpe/yourpayments/transactions` from your Amazon store with your existing login cookies, paginating through the page's widget-form POST. Each entry is an actual card charge or refund credit with its order ID. Split shipments produce one charge each, so they match correctly.
2. **Matches them to Actual transactions.** It fetches Actual transactions for the selected accounts over the same period, plus a 60-day lookback so refunds can find their original purchase. Each charge is matched to an outflow, and each credit to an inflow, when all of these hold:
   - the amount is exactly the same;
   - the payee or the bank's `imported_payee` contains "amazon" or "amzn";
   - the transaction isn't a transfer and its notes don't already carry an Amazon order ID;
   - the date is within -1 to +7 days.

   Digital orders are skipped.
3. **Reads the items from each invoice.** For matched orders it fetches the invoice and parses item names and prices with cheerio. It handles both the modern order page and the legacy print invoice, and amounts in any supported currency and notation (`49,99 €`, `EUR 49,99`, `£49.99`, `1 234,56 zł`). Unparseable pages are skipped rather than guessed at, and their raw HTML can be exported from the popup for debugging.
4. **Nothing is written until you click Apply.** Scanning is a dry run: proposals show in the popup first. Re-scanning is safe, because transactions whose notes already contain an order ID are left alone.

### About splits

actual-http-api's update endpoint doesn't accept subtransactions, so a split is applied in two steps:

1. **Create a new split transaction** with the same account, date, amount, payee, cleared state and `imported_id`. Keeping `imported_id` stops bank sync from importing it again as a duplicate.
2. **Delete the original.**

Each subtransaction starts with the original category. Reconciled transactions and existing splits are never recreated. If you'd rather not have transactions recreated, untick "Split multi-item orders per item" and only notes will be written.

## Development

- `npm run dev`: WXT dev mode with reload
- `npm run smoke`: parser/matcher tests against synthetic fixtures
- `npm run typecheck`: TypeScript, strict mode
- `npx tsx scripts/parse-captures.ts <actual-amazon-debug.json>`: run the invoice parser against real pages captured with the popup's debug export

The fragile piece is the parsing in `lib/amazon.ts`, because Amazon's markup varies and changes. If parsing breaks, export the debug data from the popup, adjust the selectors or regexes, and pin the case as a fixture in `scripts/smoke.ts`.

## Privacy

Fully client-side: no backend, no analytics, no third parties. See [PRIVACY.md](PRIVACY.md).

## Disclaimer

Unofficial project, not affiliated with Actual Budget or Amazon. The extension automates reading pages from your own Amazon account, and Amazon can change its markup at any time and break parsing. Review proposals before applying, and try it on a copy of your budget first.

## Support

If the extension saves you time, you can [buy me a coffee on Ko-fi](https://ko-fi.com/K5K82CH6K0). It's entirely optional: every feature is free.

## License

[MIT](LICENSE). Based on the original work by Joe Paravisini.
