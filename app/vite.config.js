import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// <!--#include name.html--> pulls in partials/name.html, so the console and
// the dashboard share one copy of the login and wallet markup.
const includePartials = {
  name: 'include-partials',
  transformIndexHtml: {
    order: 'pre',
    handler: (html) => html.replace(/^.*<!--#include ([\w-]+\.html)-->\n/gm, (_, name) => readFileSync(resolve(__dirname, 'partials', name), 'utf8')),
  },
};

export default defineConfig({
  plugins: [includePartials],
  // The wallets-kit dependency chain references Node's `global` at import
  // time. Without this polyfill the production build silently breaks every
  // wallet-connect click (this was a real bug found via a headless-browser
  // click-through in the original build, not caught by `vite build` alone).
  define: {
    global: 'globalThis',
  },
  server: {
    port: 5173,
  },
  build: {
    rollupOptions: {
      // Multi-page build: the worker console (index.html) and the
      // read-only buyer dashboard (dashboard.html) are separate front
      // doors for separate audiences, but ship from the same static site.
      input: {
        main: resolve(__dirname, 'index.html'),
        dashboard: resolve(__dirname, 'dashboard.html'),
        hunt: resolve(__dirname, 'hunt.html'),
        leaderboard: resolve(__dirname, 'leaderboard.html'),
        uk: resolve(__dirname, 'uk.html'),
        check: resolve(__dirname, 'check.html'),
        admin: resolve(__dirname, 'admin.html'),
      },
    },
  },
});
