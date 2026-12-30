const DEMO_ROUTES = [
  ['GET', /^\/(health|stats|config)$/],
  ['POST', /^\/oracle\/sandbox$/],
  ['POST', /^\/claims\/check$/],
  ['POST', /^\/uk\/check$/],
  ['GET', /^\/oracle\/\d+$/],
];

export function isDemoRoute(method, path) {
  const verb = method === 'HEAD' ? 'GET' : method; // uptime monitors probe with HEAD
  return DEMO_ROUTES.some(([m, re]) => m === verb && re.test(path));
}
