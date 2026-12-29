import { StrKey } from '@stellar/stellar-sdk';

const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'use'];

function catchAsync(handler) {
  // Express tells error handlers apart by arity (4) — leave those alone.
  if (typeof handler !== 'function' || handler.length === 4) return handler;
  return function safeHandler(req, res, next) {
    const result = handler(req, res, next);
    if (result && typeof result.catch === 'function') result.catch((err) => next(err ?? new Error('handler rejected without a reason')));
    return result;
  };
}

/**
 * Express 4 ignores the promise an async handler returns, so a store or RPC
 * failure inside one becomes an unhandled rejection, which kills the
 * process — and with it every question being settled at the time. Wrapping
 * the registration methods once covers every route and middleware,
 * including ones added later, instead of relying on each to try/catch.
 * Must be called before any route is registered.
 */
export function forwardAsyncErrors(app) {
  for (const method of METHODS) {
    const original = app[method].bind(app);
    app[method] = (...args) => original(...args.map((a) => (Array.isArray(a) ? a.map(catchAsync) : catchAsync(a))));
  }
  return app;
}

/** 400 unless :address is a Stellar account (G...). */
export function requireStellarAddress(req, res, next) {
  if (!StrKey.isValidEd25519PublicKey(req.params.address)) {
    return res.status(400).json({ error: 'address must be a valid Stellar address (G...)' });
  }
  next();
}

export function notFoundHandler(req, res) {
  res.status(404).json({ error: 'not found' });
}

const CLIENT_ERRORS = {
  'entity.parse.failed': 'request body is not valid JSON',
  'entity.too.large': 'request body is too large',
};

/** Last middleware: every error leaves as JSON, and nothing internal does. */
export function errorHandler(err, req, res, next) {
  const status = Number(err?.status ?? err?.statusCode);
  // Only trust a 4xx that body-parser/express marked as safe to expose. An
  // upstream error (e.g. axios) can carry a 4xx `status` of its own that
  // says nothing about this caller's request.
  // (URIError is express's own "malformed %-encoding in the path".)
  const isClientError = (err?.expose === true || err instanceof URIError) && status >= 400 && status < 500;
  if (!isClientError) req.log?.error({ err }, 'unhandled request error');

  if (res.headersSent) {
    // Mid-stream (SSE): too late for a status, so just drop the connection.
    res.destroy();
    return;
  }
  if (isClientError) res.status(status).json({ error: CLIENT_ERRORS[err.type] || 'bad request' });
  else res.status(500).json({ error: 'internal server error' });
}
