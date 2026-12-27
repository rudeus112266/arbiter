const DEMO_ROUTES = [
  ['GET', /^\/(health|stats)$/],
  ['POST', /^\/oracle\/sandbox$/],
  ['GET', /^\/oracle\/\d+$/],
];

export function isDemoRoute(method, path) {
  return DEMO_ROUTES.some(([m, re]) => m === method && re.test(path));
}
