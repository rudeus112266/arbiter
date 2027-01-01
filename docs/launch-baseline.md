# Launch baseline (2026-12-27, feat/mobile-pwa @ af0b738 + uncommitted WIP)
- backend: 240/240 tests pass (30.4s)
- app: 16/16 tests pass, vite build OK
- contract: 56/56 tests pass
- demo-agent: syntax check OK
- npm audit --omit=dev: backend 2 high, demo-agent 2 high, app high + moderate (axios, decode-uri-component, elliptic, semver, stream-json, toml)
- live: landing and app return 200 on Vercel; backend is GONE (Railway "Application not found"), so sandbox ask and login fail for every visitor
