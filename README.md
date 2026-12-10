# My World Monitor

A global intelligence dashboard: an interactive world map with live and static data
layers (borders, submarine cables, military bases, earthquakes, natural events,
flights, conflict zones) plus an economic indicators panel.

## Stack

npm workspaces monorepo:

| Path             | Package               | Tech                                                  |
|------------------|-----------------------|-------------------------------------------------------|
| `apps/api`       | `@worldmonitor/api`   | Node, Fastify, in-memory TTL cache, SSE               |
| `apps/web`       | `@worldmonitor/web`   | React 18, Vite, D3 (SVG), Zustand, TanStack Query, Recharts |
| `packages/types` | `@worldmonitor/types` | Shared TypeScript types                               |

The web app calls the API through the Vite dev proxy (`/api` → `http://localhost:3001`).

## Getting started

Requires **Node.js ≥ 20.12** (uses `process.loadEnvFile`).

```bash
npm install
cp .env.example .env   # optional — all keys are optional
npm run dev            # API on :3001, web on :5173
```

## Configuration

The API loads `.env` from the repository root at startup; variables already set in
the environment take precedence. See [`.env.example`](.env.example) for all keys.
Without keys the app still runs:

| Variable                                | Without it                         |
|-----------------------------------------|------------------------------------|
| `FRED_API_KEY`                          | Demo economic series (`isDemo`)    |
| `OPENSKY_CLIENT_ID` / `OPENSKY_CLIENT_SECRET` | Anonymous OpenSky (lower limits) |
| `OPENSKY_POLL_INTERVAL_MS`              | `15000`                            |
| `ACLED_EMAIL` / `ACLED_PASSWORD`        | GDELT events, then demo data       |
| `PORT`                                  | `3001`                             |

OpenSky credits are limited: one global poll costs 4 credits, anonymous users get
400/day and standard accounts 4,000/day. When credits run out the API pauses polling
until OpenSky allows retries and the UI keeps showing the last snapshot.

GDELT conflict data comes from news coverage, so it over-represents countries with
heavy English-language media (for example the US). ACLED data is curated and should
be preferred when you have credentials.

If upstream calls fail with `fetch failed` / `unable to get local issuer certificate`
(common behind corporate TLS proxies), start Node with `NODE_OPTIONS=--use-system-ca`
or set `NODE_EXTRA_CA_CERTS` to your proxy's CA bundle.

## Scripts (repo root)

| Command             | Description                                         |
|---------------------|-----------------------------------------------------|
| `npm run dev`       | Run API and web together                            |
| `npm run dev:api`   | API only (`tsx watch`)                              |
| `npm run dev:web`   | Web only (Vite)                                     |
| `npm run build`     | Build types → API (`apps/api/dist`) → web (`apps/web/dist`) |
| `npm run typecheck` | Type-check all workspaces                           |

Run the built API with `npm start -w apps/api`.

## API endpoints

| Endpoint                        | Source                      | Cache  |
|---------------------------------|-----------------------------|--------|
| `GET /api/health`               | —                           | —      |
| `GET /api/layers/countries`     | Natural Earth (GitHub)      | 1 h    |
| `GET /api/layers/cables`        | Submarine cables GeoJSON    | 1 h    |
| `GET /api/layers/bases`         | Static dataset              | —      |
| `GET /api/disasters/earthquakes`| USGS (M ≥ 4.0)              | 1 min  |
| `GET /api/disasters/eonet`      | NASA EONET                  | 5 min  |
| `GET /api/economic/indicators`  | FRED or demo                | 1 h    |
| `GET /api/economic/series/:id`  | FRED or demo                | 1 h    |
| `GET /api/flights/snapshot`     | OpenSky                     | 15 s   |
| `GET /api/flights/stream`       | OpenSky, pushed via SSE (`snapshot`, `upstream_error`) | 15 s poll |
| `GET /api/flights/stats`        | —                           | —      |
| `GET /api/conflict/events`      | ACLED → GDELT 2.0 export → demo | 30 min (5 min on fallback) |
| `GET /api/conflict/hotspots`    | Same source as events, aggregated | 30 min |
| `GET /api/conflict/meta`        | Source currently in use     | —      |

## Project layout

```
apps/api/src
  index.ts          server setup, static layer routes
  env.ts            .env loading
  lib/              cache.ts (TTL cache), sse.ts (SSE channels), oauth.ts, unzip.ts
  routes/           disasters, economic, flights, conflict
  data/bases.ts     static military bases
apps/web/src
  WorldMonitor.tsx  root component
  components/       panels, top bar, sidebar, tooltip
  layers/           one SVG layer per data source
  hooks/            data fetching (TanStack Query, SSE), map helpers
  store/            Zustand store (layers, filters, selection)
packages/types/src  shared types
```

## Status

Done: base map and static layers, disasters, economic panel, live flights (SSE),
conflict layer. Not yet: tests, linting config, CI, persistence (PostGIS/Redis),
deployment, and the planned AI features.
