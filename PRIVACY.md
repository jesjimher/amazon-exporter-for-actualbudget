# Privacy policy

**Last updated: December 15, 2026**

Amazon Exporter for Actual Budget is a browser extension that runs entirely on your device. There is no backend server, no analytics, and no third-party service of any kind.

## What data the extension accesses

- **Amazon order data.** With your permission, the extension reads pages from the Amazon store you pick in the popup (for example amazon.es) using your existing browser login. It asks for access only to that store's domain. It reads the card transactions page (charge and refund amounts, dates, order IDs, payment method last 4 digits) and order invoices (item names and prices).
- **Actual Budget data.** Through your own actual-http-api server, the extension reads your budget's accounts, payees, categories and transactions. Only when you click Apply, it writes transaction notes and creates splits. A split is made by creating the split transaction and deleting the original.

## What data the extension stores

All storage is the extension's local browser storage on your device:

- Your actual-http-api server URL and API key, the budget Sync ID and, if you enter it, the budget's encryption password
- Your selected Amazon store, accounts and scan settings
- The results of the latest scan, including proposed notes and, for debugging, the raw HTML of Amazon pages that failed to parse

Connection details you have typed but not saved yet are kept in the extension's session storage, which lives in memory and is cleared when the browser quits.

Nothing is stored anywhere else.

## Where data is sent

Data is sent to exactly two places, both at your direction: the Amazon store you picked (reads, using your existing session) and your own actual-http-api server (reads, plus the writes you approve). No data is sent to the extension's author or to any third party, and none is sold.

## Data retention and deletion

Data persists only in your browser's local extension storage. Removing the extension deletes all of it. You can revoke access at any time by changing actual-http-api's `API_KEY`, and you can manage site access from the extension's site-permission settings in Chrome.

## Changes

Changes to this policy are published in this file with an updated date. The version history is visible in the repository's git log.

## Contact

Open an issue at [github.com/jesjimher/amazon-exporter-for-actualbudget](https://github.com/jesjimher/amazon-exporter-for-actualbudget/issues).
