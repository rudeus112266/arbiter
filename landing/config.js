/* ---------------------------------------------------------------------
   Where the Arbiter API and app live. This is the only place to change it.

   Served by the backend under /welcome/, the page always uses its own
   origin and the two constants below are ignored.

   Hosted anywhere else (for example on Vercel), set API_BASE to the origin
   of a running backend, such as "https://arbiter.example.com". That
   backend's ALLOWED_ORIGINS must include this page's origin. APP_BASE is
   only needed when the app is not served by the same host as the API.
   While API_BASE is empty the page says the demo is not connected and
   hides links to the app, instead of sending visitors to a dead address.
--------------------------------------------------------------------- */
(() => {
  "use strict";

  const API_BASE = "";
  const APP_BASE = "";

  const servedByBackend = /^\/welcome(\/|$)/.test(window.location.pathname);
  const clean = (url) => url.trim().replace(/\/+$/, "");
  const apiBase = servedByBackend ? window.location.origin : clean(API_BASE);

  window.ARBITER_CONFIG = Object.freeze({
    apiBase,
    appBase: servedByBackend ? window.location.origin : clean(APP_BASE) || apiBase,
  });
})();
