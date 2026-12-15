import { defineConfig } from 'wxt';
import { ALL_MARKETPLACE_ORIGINS } from './lib/marketplace';
import { thirdPartyLicenses } from './scripts/third-party-licenses';

export default defineConfig({
  vite: () => ({ plugins: [thirdPartyLicenses()] }),
  manifest: {
    name: 'Amazon Exporter for Actual Budget',
    description:
      'Match Amazon order history to Actual Budget transactions: item-name notes, refund attribution, and per-item splits.',
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      96: 'icon/96.png',
      128: 'icon/128.png',
    },
    permissions: ['storage'],
    optional_host_permissions: [
      // Every supported store; the popup requests only the one picked.
      ...ALL_MARKETPLACE_ORIGINS,
      // The actual-http-api server is self-hosted at a user-chosen URL; the
      // popup requests access to that one host when the connection is saved.
      'https://*/*',
      'http://*/*',
    ],
  },
});
