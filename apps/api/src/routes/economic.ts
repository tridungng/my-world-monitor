/**
 * Economic indicators API routes.
 *
 * Provides real-time economic and financial data from the Federal Reserve Economic Data (FRED) API.
 * Tracks key US economic indicators including employment, inflation, interest rates, and commodity prices.
 *
 * @module routes/economic
 *
 * @description
 * Routes include:
 * - `/api/economic/indicators` - All economic indicators (batch endpoint)
 * - `/api/economic/series/:id` - Individual indicator drill-down
 *
 * Data sources:
 * - **FRED API** - US Federal Reserve Economic Data (requires FRED_API_KEY)
 * - **Demo data** - Realistic synthetic data for development when API key not configured
 *
 * Caching strategy:
 * - All indicators cached for 1 hour (economic data updates are slower-moving)
 * - Demo data includes plausible trends and realistic value ranges
 * - Individual series can be requested for detailed drill-down analysis
 *
 * @example
 * // Fetch all economic indicators
 * const indicators = await fetch('/api/economic/indicators').then(r => r.json());
 *
 * @example
 * // Get single indicator (e.g., unemployment rate)
 * const unrate = await fetch('/api/economic/series/UNRATE').then(r => r.json());
 */

import type {FastifyInstance} from "fastify";
import type {FREDSeries, EconomicSeriesId} from "@worldmonitor/types";
import {getOrFetch} from "../lib/cache.js";

const TTL_FRED = 60 * 60_000; // 1 hour

/**
 * Metadata for all tracked economic series.
 *
 * Includes human-readable titles, units of measurement, and update frequency
 * for each FRED series ID. Used for display and demo data generation.
 *
 * @type {Record<EconomicSeriesId, {title: string; units: string; frequency: string}>}
 *
 * @property {Object} UNRATE - US Unemployment Rate
 * @property {Object} CPIAUCSL - Consumer Price Index (inflation)
 * @property {Object} FEDFUNDS - Federal Reserve interest rate target
 * @property {Object} DCOILWTICO - WTI crude oil prices
 * @property {Object} T10Y2Y - Yield curve spread (10yr - 2yr Treasury)
 */
const SERIES_META: Record<EconomicSeriesId, { title: string; units: string; frequency: string }> = {
    UNRATE: {title: "Unemployment Rate", units: "%", frequency: "Monthly"},
    CPIAUCSL: {title: "CPI (Inflation Index)", units: "Index", frequency: "Monthly"},
    FEDFUNDS: {title: "Federal Funds Rate", units: "%", frequency: "Monthly"},
    DCOILWTICO: {title: "WTI Crude Oil Price", units: "$/bbl", frequency: "Daily"},
    T10Y2Y: {title: "10yr-2yr Treasury Spread", units: "%", frequency: "Daily"},
};

const ALL_SERIES: EconomicSeriesId[] = ["UNRATE", "CPIAUCSL", "FEDFUNDS", "DCOILWTICO", "T10Y2Y"];

// ─── FRED fetcher ─────────────────────────────────────────────────────────────

/**
 * Fetches a single economic time series from the FRED API.
 *
 * Retrieves historical observations for a specific economic indicator. The number of
 * observations returned varies by series frequency:
 * - Monthly series (UNRATE, CPIAUCSL, FEDFUNDS): ~36 observations (~3 years)
 * - Daily series (DCOILWTICO, T10Y2Y): ~36 observations (~6-7 weeks)
 *
 * Data starts from 2020-01-01 and is returned in ascending chronological order,
 * ready for charting. Missing values (represented as "." in FRED) are converted to null.
 *
 * @async
 * @param {EconomicSeriesId} seriesId - The FRED series identifier (e.g., 'UNRATE')
 * @param {string} apiKey - FRED API key (from FRED_API_KEY environment variable)
 * @returns {Promise<FREDSeries>} Complete series with metadata and observations
 * @throws {Error} If API returns non-2xx status
 *
 * @example
 * const unemployment = await fetchFREDSeries('UNRATE', apiKey);
 * // Returns { id: 'UNRATE', title: 'Unemployment Rate', units: '%', ... }
 */
async function fetchFREDSeries(seriesId: EconomicSeriesId, apiKey: string): Promise<FREDSeries> {
    const url = new URL("https://api.stlouisfed.org/fred/series/observations");
    url.searchParams.set("series_id", seriesId);
    url.searchParams.set("api_key", apiKey);
    url.searchParams.set("file_type", "json");
    url.searchParams.set("limit", "36");   // ~3 years monthly / ~6 weeks daily
    url.searchParams.set("sort_order", "desc");
    url.searchParams.set("observation_start", "2020-01-01");

    const res = await fetch(url.toString());
    if (!res.ok) throw new Error(`FRED ${seriesId} returned ${res.status}`);

    const json = await res.json() as {
        observations: { date: string; value: string }[]
    };

    const meta = SERIES_META[seriesId];
    return {
        id: seriesId,
        title: meta.title,
        units: meta.units,
        frequency: meta.frequency,
        observations: json.observations
            .map((o) => ({date: o.date, value: o.value === "." ? null : parseFloat(o.value)}))
            .reverse(), // ascending for charts
    };
}

// ─── Demo data (shown when FRED_API_KEY is not set) ───────────────────────────

/**
 * Generates realistic demo economic data for development and UI testing.
 *
 * Creates synthetic but plausible time series data with trends matching real economic patterns:
 * - Unemployment: Ranges 3.4%-4.3% with realistic employment cycles
 * - CPI: Steady inflation trend (296 → 310 index)
 * - Federal Funds Rate: Realistic interest rate movements (4.33% → 5.33% spike)
 * - Oil prices: Daily volatility pattern ($68-$92/barrel)
 * - Yield curve: Inverted to positive (recession to expansion)
 *
 * The `isDemo` flag is set to true so the UI can display a "demo data" indicator.
 * Timestamps are generated backwards from today to match real data format.
 *
 * @param {EconomicSeriesId} id - The series to generate demo data for
 * @returns {FREDSeries} Demo series with 12 observations (newest first)
 *
 * @example
 * const demoUnemp = buildDemoSeries('UNRATE');
 * // Returns realistic unemployment data flagged as demo
 */
function buildDemoSeries(id: EconomicSeriesId): FREDSeries {
    const meta = SERIES_META[id];
    const demos: Record<EconomicSeriesId, number[]> = {
        UNRATE: [3.5, 3.4, 3.5, 3.7, 3.9, 4.0, 4.1, 3.9, 3.8, 3.7, 4.2, 4.3],
        CPIAUCSL: [296, 297, 299, 301, 302, 303, 305, 306, 307, 308, 309, 310],
        FEDFUNDS: [4.33, 4.33, 5.08, 5.33, 5.33, 5.33, 5.33, 5.33, 5.08, 4.83, 4.58, 4.33],
        DCOILWTICO: [72, 76, 81, 85, 78, 83, 88, 92, 80, 74, 68, 72],
        T10Y2Y: [-1.0, -0.9, -0.8, -0.7, -0.5, -0.3, -0.1, 0.1, 0.2, 0.3, 0.2, 0.1],
    };
    const now = new Date();
    return {
        id,
        title: meta.title,
        units: meta.units,
        frequency: meta.frequency,
        isDemo: true,
        observations: demos[id].map((value, i) => {
            const d = new Date(now);
            d.setMonth(d.getMonth() - (demos[id].length - 1 - i));
            return {date: d.toISOString().slice(0, 10), value};
        }),
    };
}

// ─── Route registration ───────────────────────────────────────────────────────

/**
 * Registers economic data API routes with Fastify.
 *
 * Sets up two endpoints with intelligent fallback behavior:
 * - `GET /api/economic/indicators` - Returns all 5 economic series as a batch
 * - `GET /api/economic/series/:id` - Returns a single series by ID
 *
 * **Data source selection:**
 * - If `FRED_API_KEY` environment variable is set: Uses live FRED API data
 * - If not set: Returns demo data flagged with `isDemo: true` for UI testing
 *
 * **Caching:**
 * - All data cached for 1 hour (TTL_FRED = 3,600,000ms)
 * - Batch endpoint caches under key "fred_all"
 * - Individual series cached under key "fred_{seriesId}"
 *
 * **Error handling:**
 * - Unknown series IDs return 400 status with error message
 * - FRED API errors (4xx/5xx) are thrown and return 500 to client
 *
 * @async
 * @param {FastifyInstance} app - Fastify application instance
 *
 * @example
 * await economicRoutes(app);
 * // Now available:
 * // GET /api/economic/indicators
 * // GET /api/economic/series/UNRATE
 * // GET /api/economic/series/CPIAUCSL
 * // etc.
 */
export async function economicRoutes(app: FastifyInstance) {
    app.get("/api/economic/indicators", async () => {
        const apiKey = process.env.FRED_API_KEY;

        if (!apiKey) {
            // Return demo data so charts still render — clearly flagged
            return ALL_SERIES.map(buildDemoSeries);
        }

        return getOrFetch("fred_all", TTL_FRED, () =>
            Promise.all(ALL_SERIES.map((id) => fetchFREDSeries(id, apiKey)))
        );
    });

    // Individual series endpoint for future drill-down
    app.get<{ Params: { id: string } }>("/api/economic/series/:id", async (req, reply) => {
        const id = req.params.id as EconomicSeriesId;
        if (!ALL_SERIES.includes(id)) return reply.status(400).send({error: "Unknown series"});

        const apiKey = process.env.FRED_API_KEY;
        if (!apiKey) return buildDemoSeries(id);

        return getOrFetch(`fred_${id}`, TTL_FRED, () => fetchFREDSeries(id, apiKey));
    });
}