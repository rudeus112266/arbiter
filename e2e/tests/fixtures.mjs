import { test as base, expect } from '@playwright/test';

export { expect };

export const test = base.extend({
  baseURL: async ({}, use) => use(process.env.E2E_BASE_URL),

  /** Nothing leaves this machine: Horizon and Soroban are answered here, any
   * other host is refused and fails the test. */
  stubbedNetwork: [
    async ({ context, baseURL }, use) => {
      const unexpected = [];
      await context.route(
        (url) => url.origin !== baseURL && url.protocol.startsWith('http'),
        async (route) => {
          const url = new URL(route.request().url());
          const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
          const account = url.pathname.match(/\/accounts\/(G[A-Z2-7]{55})$/);
          if (url.hostname.includes('horizon') && account) {
            return route.fulfill({
              headers,
              json: { id: account[1], account_id: account[1], sequence: '1', balances: [{ asset_type: 'credit_alphanum4', asset_code: 'USDC', balance: '5.0000000' }] },
            });
          }
          if (url.hostname.includes('soroban')) {
            return route.fulfill({ headers, json: { jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'stubbed' } } });
          }
          unexpected.push(url.href);
          return route.abort();
        },
      );
      await use(null);
      expect(unexpected, 'requests to other hosts').toEqual([]);
    },
    { auto: true },
  ],
});
