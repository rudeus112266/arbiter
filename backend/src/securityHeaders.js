/**
 * The app keeps a quick-start wallet's secret key in localStorage, so any
 * script that manages to run on this origin can take the money. Scripts and
 * styles therefore come from our own files only: no inline script, no eval, no CDN.
 * `connect` lists the other origins the app talks to from the browser.
 */
export function contentSecurityPolicy(connect = []) {
  const directives = {
    'default-src': ["'self'"],
    'script-src': ["'self'"],
    'style-src': ["'self'"],
    // The wallet picker positions itself with style="" attributes. Only
    // those: injected <style> blocks and stylesheets stay blocked.
    'style-src-attr': ["'unsafe-inline'"],
    // Wallet logos in the wallet picker.
    'img-src': ["'self'", 'data:', 'https://stellar.creit.tech', 'https://storage.herewallet.app'],
    // HOT Wallet, one of the wallets on offer, signs in a frame from
    // hot-labs.org and passes the request through h4n.app.
    'connect-src': ["'self'", ...new Set(connect), 'https://h4n.app'],
    'frame-src': ['https://hot-labs.org'],
    'object-src': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  };
  return Object.entries(directives).map(([name, sources]) => `${name} ${sources.join(' ')}`).join('; ');
}

const SIX_MONTHS_S = 180 * 24 * 60 * 60;

/** `connectOrigins` is read per request: an anchor's own endpoints are only
 * known once its stellar.toml has been fetched. */
export function securityHeaders(connectOrigins) {
  return (req, res, next) => {
    res.set({
      'Content-Security-Policy': contentSecurityPolicy(connectOrigins()),
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY', // frame-ancestors, for browsers that predate it
      'Referrer-Policy': 'same-origin',
      // Not plain same-origin: xBull and Albedo sign in a pop-up that has to
      // be able to answer the page that opened it.
      'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
    });
    // Browsers remember this, so only ever say it over a connection that
    // really was https (behind a proxy that takes TRUST_PROXY).
    if (req.secure) res.set('Strict-Transport-Security', `max-age=${SIX_MONTHS_S}`);
    next();
  };
}
