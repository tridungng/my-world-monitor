/**
 * Conflict events and hotspot API routes.
 *
 * Data comes from a single fallback chain; events and hotspots always share the same source:
 * 1. **ACLED** — when ACLED_EMAIL + ACLED_PASSWORD are set (OAuth, https://acleddata.com/api)
 * 2. **GDELT** — free, no auth: the latest GDELT 2.0 event export files (CAMEO 18–20)
 * 3. **Demo data** — curated conflict zones for development/UI testing
 *
 * Routes:
 * - `/api/conflict/events`   — recent conflict events (newest first)
 * - `/api/conflict/hotspots` — events aggregated into named zones
 * - `/api/conflict/meta`     — which source is currently serving data
 */

import type {FastifyBaseLogger, FastifyInstance} from "fastify";
import type {ConflictEvent, ConflictHotspot, ConflictMeta, ConflictSource} from "@worldmonitor/types";
import {createTokenProvider, fetchWithToken, type TokenProvider} from "../lib/oauth.js";
import {extractFirstZipEntry} from "../lib/unzip.js";

const TTL_PRIMARY = 30 * 60_000;  // successful load from the preferred source
const TTL_FALLBACK = 5 * 60_000;  // retry the preferred source sooner after a fallback
const MAX_EVENTS_RESPONSE = 1000;

// ─── Demo data — realistic active conflict zones (when no API key) ─────────────

/**
 * Pre-curated demo conflict hotspots for development and UI testing.
 *
 * Contains realistic, up-to-date conflict zones with accurate severity levels,
 * fatality counts, and actor information. Used when no ACLED API key is configured
 * or as a high-quality fallback.
 *
 * @type {ConflictHotspot[]}
 */
const DEMO_HOTSPOTS: ConflictHotspot[] = [
    {
        id: "ukraine", name: "Ukraine War", country: "Ukraine",
        lat: 49.0, lon: 31.5, severity: "critical",
        activeConflicts: 340, fatalities30d: 2400,
        trend: "escalating",
        actors: ["Ukrainian Armed Forces", "Russian Armed Forces", "Wagner Group"],
        lastEvent: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(), isDemo: true, source: "demo",
    },
    {
        id: "gaza", name: "Gaza Conflict", country: "Palestine",
        lat: 31.35, lon: 34.31, severity: "critical",
        activeConflicts: 180, fatalities30d: 3100,
        trend: "stable",
        actors: ["IDF", "Hamas", "Islamic Jihad"],
        lastEvent: new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString(), isDemo: true, source: "demo",
    },
    {
        id: "sudan", name: "Sudan Civil War", country: "Sudan",
        lat: 15.5, lon: 32.5, severity: "critical",
        activeConflicts: 210, fatalities30d: 1800,
        trend: "escalating",
        actors: ["SAF", "RSF (Rapid Support Forces)"],
        lastEvent: new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString(), isDemo: true, source: "demo",
    },
    {
        id: "myanmar", name: "Myanmar Civil War", country: "Myanmar",
        lat: 19.7, lon: 96.1, severity: "high",
        activeConflicts: 90, fatalities30d: 650,
        trend: "escalating",
        actors: ["Tatmadaw (SAC)", "PDF", "KNLA", "TNLA"],
        lastEvent: new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString(), isDemo: true, source: "demo",
    },
    {
        id: "sahel", name: "Sahel Insurgency", country: "Mali/Burkina Faso",
        lat: 13.5, lon: -2.0, severity: "high",
        activeConflicts: 60, fatalities30d: 420,
        trend: "escalating",
        actors: ["JNIM", "ISWAP", "GSIM", "Wagner/Africa Corps"],
        lastEvent: new Date(Date.now() - 18 * 60 * 60 * 1000).toISOString(), isDemo: true, source: "demo",
    },
    {
        id: "somalia", name: "Somalia / Al-Shabaab", country: "Somalia",
        lat: 5.1, lon: 46.2, severity: "high",
        activeConflicts: 45, fatalities30d: 280,
        trend: "stable",
        actors: ["Al-Shabaab", "SNA", "ATMIS"],
        lastEvent: new Date(Date.now() - 10 * 60 * 60 * 1000).toISOString(), isDemo: true, source: "demo",
    },
    {
        id: "drc", name: "DRC / M23 Conflict", country: "DR Congo",
        lat: -1.6, lon: 29.2, severity: "high",
        activeConflicts: 75, fatalities30d: 490,
        trend: "escalating",
        actors: ["M23", "FARDC", "RDF (Rwanda)"],
        lastEvent: new Date(Date.now() - 8 * 60 * 60 * 1000).toISOString(), isDemo: true, source: "demo",
    },
    {
        id: "haiti", name: "Haiti Gang Violence", country: "Haiti",
        lat: 18.9, lon: -72.3, severity: "high",
        activeConflicts: 30, fatalities30d: 310,
        trend: "stable",
        actors: ["G9 Alliance", "GPEP", "National Police of Haiti"],
        lastEvent: new Date(Date.now() - 14 * 60 * 60 * 1000).toISOString(), isDemo: true, source: "demo",
    },
    {
        id: "west_bank", name: "West Bank Tensions", country: "Palestine",
        lat: 31.95, lon: 35.3, severity: "medium",
        activeConflicts: 25, fatalities30d: 120,
        trend: "escalating",
        actors: ["IDF", "Palestinian factions"],
        lastEvent: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(), isDemo: true, source: "demo",
    },
    {
        id: "ethiopia", name: "Amhara / Oromia Violence", country: "Ethiopia",
        lat: 9.0, lon: 38.7, severity: "medium",
        activeConflicts: 35, fatalities30d: 200,
        trend: "stable",
        actors: ["ENDF", "Amhara Fano", "OLF-OLA"],
        lastEvent: new Date(Date.now() - 20 * 60 * 60 * 1000).toISOString(), isDemo: true, source: "demo",
    },
    {
        id: "kashmir", name: "Kashmir Insurgency", country: "India/Pakistan",
        lat: 34.0, lon: 74.8, severity: "medium",
        activeConflicts: 15, fatalities30d: 45,
        trend: "stable",
        actors: ["LeT", "JeM", "Indian Army"],
        lastEvent: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(), isDemo: true, source: "demo",
    },
    {
        id: "nagorno", name: "South Caucasus Tension", country: "Armenia/Azerbaijan",
        lat: 40.1, lon: 46.9, severity: "low",
        activeConflicts: 5, fatalities30d: 8,
        trend: "deescalating",
        actors: ["Armenian Armed Forces", "Azerbaijani Armed Forces"],
        lastEvent: new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString(), isDemo: true, source: "demo",
    },
    {
        id: "south_china_sea", name: "South China Sea Tensions", country: "Multi-state",
        lat: 12.0, lon: 114.0, severity: "medium",
        activeConflicts: 10, fatalities30d: 0,
        trend: "escalating",
        actors: ["PLAN", "Philippine Navy", "Vietnamese Coast Guard"],
        lastEvent: new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString(), isDemo: true, source: "demo",
    },
    {
        id: "iraq_syria", name: "Syria / Iraq Instability", country: "Syria",
        lat: 35.0, lon: 38.5, severity: "medium",
        activeConflicts: 25, fatalities30d: 90,
        trend: "stable",
        actors: ["ISIS remnants", "SDF", "SAA", "US forces"],
        lastEvent: new Date(Date.now() - 16 * 60 * 60 * 1000).toISOString(), isDemo: true, source: "demo",
    },
    {
        id: "mozambique", name: "Mozambique Insurgency", country: "Mozambique",
        lat: -13.2, lon: 38.5, severity: "medium",
        activeConflicts: 20, fatalities30d: 75,
        trend: "deescalating",
        actors: ["ISIS-Mozambique (Ansar al-Sunna)", "FADM", "SADC forces"],
        lastEvent: new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString(), isDemo: true, source: "demo",
    },
];

/**
 * Generates plausible conflict events from hotspot data for development.
 *
 * Creates synthetic but realistic events with:
 * - Event types matching real ACLED categories (Battle, Explosion, Violence against civilians, etc.)
 * - Jittered locations around hotspot centers (~3km variance)
 * - Timestamps distributed across the past 72 hours
 * - Fatality counts proportional to hotspot severity
 * - Authentic actor pairings from hotspot metadata
 *
 * @returns {ConflictEvent[]} Array of generated conflict events
 */
function buildDemoEvents(): ConflictEvent[] {
    const types: ConflictEvent["type"][] = [
        "Battle", "Explosion/Remote violence", "Violence against civilians",
        "Strategic development",
    ];
    const events: ConflictEvent[] = [];
    let counter = 0;

    for (const hs of DEMO_HOTSPOTS) {
        const count = hs.severity === "critical" ? 8 : hs.severity === "high" ? 5 : 3;
        for (let i = 0; i < count; i++) {
            const jitter = (v: number) => v + (Math.random() - 0.5) * 3;
            const hoursAgo = Math.floor(Math.random() * 72);
            events.push({
                id: `demo-${hs.id}-${counter++}`,
                type: types[Math.floor(Math.random() * types.length)],
                actor1: hs.actors[0],
                actor2: hs.actors[1] ?? "Unknown",
                country: hs.country,
                region: hs.name,
                location: hs.name,
                date: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
                lat: jitter(hs.lat),
                lon: jitter(hs.lon),
                fatalities: Math.floor(Math.random() * (hs.severity === "critical" ? 30 : 10)),
                notes: `Ongoing ${hs.name.toLowerCase()} activity.`,
                source: "demo",
            });
        }
    }
    return events;
}

// ─── ACLED ────────────────────────────────────────────────────────────────────

const ACLED_TOKEN_URL = "https://acleddata.com/oauth/token";
const ACLED_READ_URL = "https://acleddata.com/api/acled/read";
const ACLED_DAYS = 30;

interface ACLEDRow {
    event_id_cnty: string;
    event_date: string;
    event_type: string;
    actor1: string;
    actor2?: string;
    country: string;
    admin1?: string;
    location: string;
    latitude: string;
    longitude: string;
    fatalities: string;
    notes?: string;
}

function createACLEDAuth(email: string, password: string): TokenProvider {
    return createTokenProvider("ACLED", ACLED_TOKEN_URL, {
        username: email,
        password,
        grant_type: "password",
        client_id: "acled",
        scope: "authenticated",
    }, 86_400);
}

/** Fetches the last 30 days of ACLED events (OAuth bearer token). */
async function fetchACLED(auth: TokenProvider): Promise<ConflictEvent[]> {
    const url = new URL(ACLED_READ_URL);
    url.searchParams.set("_format", "json");
    url.searchParams.set("limit", "5000");
    url.searchParams.set("fields", "event_id_cnty|event_date|event_type|actor1|actor2|country|admin1|location|latitude|longitude|fatalities|notes");
    url.searchParams.set("event_date", `${formatDateMinus(ACLED_DAYS)}|${formatDateMinus(0)}`);
    url.searchParams.set("event_date_where", "BETWEEN");

    const res = await fetchWithToken(auth, url.toString(), {signal: AbortSignal.timeout(20_000)});
    if (!res.ok) throw new Error(`ACLED ${res.status} ${res.statusText}`);
    const json = await res.json() as { success?: boolean; error?: unknown; data?: ACLEDRow[] };
    if (json.success === false || !Array.isArray(json.data)) {
        throw new Error(`ACLED error: ${JSON.stringify(json.error ?? json).slice(0, 200)}`);
    }

    return json.data.map((r) => ({
        id: r.event_id_cnty,
        type: r.event_type,
        actor1: r.actor1,
        actor2: r.actor2 ?? "",
        country: r.country,
        region: r.admin1 ?? "",
        location: r.location,
        date: r.event_date,
        lat: parseFloat(r.latitude),
        lon: parseFloat(r.longitude),
        fatalities: Number(r.fatalities) || 0,
        notes: r.notes?.slice(0, 200) ?? "",
        source: "acled" as const,
    }));
}

/** YYYY-MM-DD for N days ago (UTC). */
function formatDateMinus(days: number) {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - days);
    return d.toISOString().slice(0, 10);
}

// ─── GDELT 2.0 event export ───────────────────────────────────────────────────
// https://www.gdeltproject.org/data.html#rawdatafiles — a new tab-separated,
// zipped export is published every 15 minutes; lastupdate.txt points to the newest.

const GDELT_BASE = "https://data.gdeltproject.org/gdeltv2/";
const GDELT_FILES = 8;           // 8 × 15 min ≈ the last 2 hours
const GDELT_MAX_AGE_DAYS = 30;   // drop articles that reference old events

// Column indexes in the GDELT 2.0 event table (61 columns)
const G = {
    id: 0, sqlDate: 1, actor1: 6, actor2: 16, eventCode: 26, rootCode: 28, quadClass: 29,
    geoType: 51, geoName: 52, lat: 56, lon: 57, dateAdded: 59, url: 60,
} as const;

/** Maps CAMEO codes 18 (assault), 19 (fight), 20 (mass violence) onto ACLED-style types. */
function cameoType(eventCode: string): string {
    if (eventCode.startsWith("183") || eventCode === "195") return "Explosion/Remote violence";
    if (eventCode.startsWith("19")) return "Battle";
    return "Violence against civilians";
}

function titleCase(s: string): string {
    return s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

/** "20261210164500" → Date (UTC) */
function parseGdeltTimestamp(ts: string): Date {
    return new Date(Date.UTC(+ts.slice(0, 4), +ts.slice(4, 6) - 1, +ts.slice(6, 8),
        +ts.slice(8, 10), +ts.slice(10, 12), +ts.slice(12, 14)));
}

function formatGdeltTimestamp(d: Date): string {
    return d.toISOString().replace(/\D/g, "").slice(0, 14);
}

export function parseGdeltExport(tsv: string, now = Date.now()): ConflictEvent[] {
    const minSqlDate = formatGdeltTimestamp(new Date(now - GDELT_MAX_AGE_DAYS * 86_400_000)).slice(0, 8);
    const events: ConflictEvent[] = [];

    for (const line of tsv.split("\n")) {
        const c = line.split("\t");
        if (c.length < 61) continue;
        if (c[G.quadClass] !== "4" || !["18", "19", "20"].includes(c[G.rootCode])) continue;
        if (c[G.geoType] === "1") continue;             // country centroid only — not a real location
        if (c[G.sqlDate] < minSqlDate) continue;
        const lat = parseFloat(c[G.lat]);
        const lon = parseFloat(c[G.lon]);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

        // "Kyiv, Kyyiv, Misto, Ukraine" → country = last part, region = the part before it
        const place = c[G.geoName].split(",").map((s) => s.trim());
        events.push({
            id: `gdelt-${c[G.id]}`,
            type: cameoType(c[G.eventCode]),
            actor1: c[G.actor1] ? titleCase(c[G.actor1]) : "Unknown",
            actor2: c[G.actor2] ? titleCase(c[G.actor2]) : "",
            country: place.at(-1) ?? "",
            region: place.length > 1 ? place.at(-2)! : "",
            location: c[G.geoName],
            date: parseGdeltTimestamp(c[G.dateAdded]).toISOString(),
            lat,
            lon,
            fatalities: 0,   // GDELT has no fatality counts
            notes: c[G.url],
            source: "gdelt",
        });
    }
    return events;
}

async function fetchGdeltExport(timestamp: string): Promise<ConflictEvent[]> {
    const res = await fetch(`${GDELT_BASE}${timestamp}.export.CSV.zip`, {signal: AbortSignal.timeout(15_000)});
    if (!res.ok) throw new Error(`GDELT export ${timestamp}: ${res.status}`);
    const zip = Buffer.from(await res.arrayBuffer());
    return parseGdeltExport(extractFirstZipEntry(zip).toString("utf8"));
}

/** Conflict events from the last ~2 hours of GDELT exports, newest first. */
async function fetchGDELT(): Promise<ConflictEvent[]> {
    const res = await fetch(`${GDELT_BASE}lastupdate.txt`, {signal: AbortSignal.timeout(10_000)});
    if (!res.ok) throw new Error(`GDELT lastupdate ${res.status}`);
    const latest = (await res.text()).match(/(\d{14})\.export\.CSV\.zip/)?.[1];
    if (!latest) throw new Error("GDELT lastupdate.txt: no export file listed");

    const start = parseGdeltTimestamp(latest).getTime();
    const stamps = Array.from({length: GDELT_FILES}, (_, i) => formatGdeltTimestamp(new Date(start - i * 15 * 60_000)));
    const results = await Promise.allSettled(stamps.map(fetchGdeltExport));

    const ok = results.filter((r): r is PromiseFulfilledResult<ConflictEvent[]> => r.status === "fulfilled");
    if (ok.length === 0) throw (results[0] as PromiseRejectedResult).reason;
    return ok.flatMap((r) => r.value).sort((a, b) => b.date.localeCompare(a.date));
}

// ─── Hotspot aggregation ──────────────────────────────────────────────────────

interface AggregationOptions {
    groupKey: (e: ConflictEvent) => string;
    /** Value compared against the thresholds (fatalities for ACLED, event count for GDELT). */
    score: (events: ConflictEvent[]) => number;
    thresholds: { critical: number; high: number; medium: number };
    minEvents: number;
}

const ACLED_AGGREGATION: AggregationOptions = {
    groupKey: (e) => `${e.country}::${e.region}`,
    score: (evs) => evs.reduce((s, e) => s + e.fatalities, 0),
    thresholds: {critical: 500, high: 100, medium: 20},
    minEvents: 3,
};

const GDELT_AGGREGATION: AggregationOptions = {
    groupKey: (e) => `${e.country}::`,
    score: (evs) => evs.length,
    thresholds: {critical: 40, high: 15, medium: 6},
    minEvents: 3,
};

/** Groups events into hotspots, keeping the 20 highest-scoring groups. */
export function aggregateHotspots(events: ConflictEvent[], opts: AggregationOptions): ConflictHotspot[] {
    const groups = new Map<string, ConflictEvent[]>();
    for (const ev of events) {
        const key = opts.groupKey(ev);
        const group = groups.get(key);
        if (group) group.push(ev);
        else groups.set(key, [ev]);
    }

    const {thresholds: t} = opts;
    return [...groups.entries()]
        .filter(([, evs]) => evs.length >= opts.minEvents)
        .map(([key, evs]) => {
            const [country, region] = key.split("::");
            const score = opts.score(evs);
            const severity: ConflictHotspot["severity"] =
                score >= t.critical ? "critical" : score >= t.high ? "high" : score >= t.medium ? "medium" : "low";
            const sum = (f: (e: ConflictEvent) => number) => evs.reduce((s, e) => s + f(e), 0);
            return {
                hotspot: {
                    id: `${evs[0].source}-${country}-${region}`.toLowerCase().replace(/\s+/g, "-"),
                    name: region || country,
                    country,
                    lat: sum((e) => e.lat) / evs.length,
                    lon: sum((e) => e.lon) / evs.length,
                    severity,
                    activeConflicts: evs.length,
                    fatalities30d: sum((e) => e.fatalities),
                    trend: "stable" as const,
                    actors: [...new Set(evs.flatMap((e) => [e.actor1, e.actor2]).filter((a) => a && a !== "Unknown"))].slice(0, 4),
                    lastEvent: evs.reduce((max, e) => (e.date > max ? e.date : max), evs[0].date),
                    source: evs[0].source,
                },
                score,
            };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, 20)
        .map((x) => x.hotspot);
}

// ─── Source selection ─────────────────────────────────────────────────────────

interface ConflictData {
    source: ConflictSource;
    events: ConflictEvent[];
    hotspots: ConflictHotspot[];
    loadedAt: string;
}

async function loadConflictData(acled: TokenProvider | null, log: FastifyBaseLogger): Promise<ConflictData> {
    const loadedAt = new Date().toISOString();

    if (acled) {
        try {
            const events = (await fetchACLED(acled)).sort((a, b) => b.date.localeCompare(a.date));
            if (events.length > 0) {
                return {source: "acled", events, hotspots: aggregateHotspots(events, ACLED_AGGREGATION), loadedAt};
            }
            log.warn("ACLED returned no events for the last 30 days (your access tier may not include recent data); falling back to GDELT");
        } catch (err) {
            log.warn({err}, "ACLED fetch failed; falling back to GDELT");
        }
    }

    try {
        const events = await fetchGDELT();
        if (events.length > 0) {
            return {source: "gdelt", events, hotspots: aggregateHotspots(events, GDELT_AGGREGATION), loadedAt};
        }
        log.warn("GDELT returned no conflict events; falling back to demo data");
    } catch (err) {
        log.warn({err}, "GDELT fetch failed; falling back to demo data");
    }

    return {source: "demo", events: buildDemoEvents(), hotspots: DEMO_HOTSPOTS, loadedAt};
}

// ─── Route registration ───────────────────────────────────────────────────────

export async function conflictRoutes(app: FastifyInstance) {
    const email = process.env.ACLED_EMAIL;
    const password = process.env.ACLED_PASSWORD;
    const acled = email && password ? createACLEDAuth(email, password) : null;
    if (!acled && process.env.ACLED_API_KEY) {
        app.log.warn("ACLED_API_KEY is no longer supported by ACLED; set ACLED_EMAIL and ACLED_PASSWORD (OAuth) instead");
    }

    let cached: { data: ConflictData; expiresAt: number } | null = null;
    let pending: Promise<ConflictData> | null = null;

    async function getData(): Promise<ConflictData> {
        if (cached && Date.now() < cached.expiresAt) return cached.data;
        pending ??= loadConflictData(acled, app.log)
            .then((data) => {
                const preferred: ConflictSource = acled ? "acled" : "gdelt";
                cached = {data, expiresAt: Date.now() + (data.source === preferred ? TTL_PRIMARY : TTL_FALLBACK)};
                return data;
            })
            .finally(() => {
                pending = null;
            });
        return pending;
    }

    app.get("/api/conflict/events", async () => (await getData()).events.slice(0, MAX_EVENTS_RESPONSE));

    app.get("/api/conflict/hotspots", async () => (await getData()).hotspots);

    app.get("/api/conflict/meta", async (): Promise<ConflictMeta> => {
        const data = await getData();
        return {source: data.source, hasACLED: Boolean(acled), lastUpdated: data.loadedAt};
    });
}
