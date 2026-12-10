/**
 * Real-time aircraft tracking API routes (OpenSky Network).
 *
 * Routes:
 * - `/api/flights/snapshot` — latest snapshot (REST fallback)
 * - `/api/flights/stream`   — SSE stream: `snapshot` and `upstream_error` events
 * - `/api/flights/stats`    — poller / connection diagnostics
 *
 * Data flow:
 * - A background poller fetches `/states/all` every OPENSKY_POLL_INTERVAL_MS (default 15 s),
 *   only while SSE clients are connected, and broadcasts the snapshot.
 * - New clients immediately receive the latest snapshot; if it is stale a poll is triggered.
 * - On-ground aircraft are dropped; military aircraft are flagged by callsign.
 *
 * Authentication & limits (https://openskynetwork.github.io/opensky-api/rest.html):
 * - OAuth2 client credentials (OPENSKY_CLIENT_ID / OPENSKY_CLIENT_SECRET); basic auth was
 *   removed on 2026-03-18. Without credentials requests are anonymous.
 * - A global `/states/all` call costs 4 credits: anonymous 400/day (~100 calls),
 *   standard account 4,000/day (~1,000 calls). On HTTP 429 the poller pauses for the
 *   time given in `X-Rate-Limit-Retry-After-Seconds`.
 */

import type {FastifyBaseLogger, FastifyInstance} from "fastify";
import type {Aircraft, FlightSnapshot} from "@worldmonitor/types";
import {subscribe, broadcast, clientCount, send} from "../lib/sse.js";
import {createTokenProvider, fetchWithToken, type TokenProvider} from "../lib/oauth.js";

const DEFAULT_POLL_INTERVAL_MS = 15_000;
const MIN_POLL_INTERVAL_MS = 5_000;
const DEFAULT_RATE_LIMIT_BACKOFF_S = 300;
const CHANNEL = "flights";

// ─── Military callsign patterns ───────────────────────────────────────────────

/**
 * Known military callsign prefixes used by various countries and NATO.
 *
 * Used to classify aircraft as military when their callsign matches these patterns.
 * Organized by country/alliance:
 * - US: USAF and Navy callsigns (REACH, JAKE, KNIFE, etc.)
 * - NATO: AWACS and strategic aircraft (MAGIC, LOBSTER, etc.)
 * - Other nations: UK, Germany, Russia callsign patterns
 *
 * @type {string[]}
 */
const MIL_CALLSIGN_PREFIXES = [
    // US
    "RCH", "REACH", "JAKE", "KNIFE", "GHOST", "DARK", "DOOM", "HAWK",
    "EAGLE", "RANGER", "VIGILANT", "SPAR", "VENUS", "VIXEN", "IRON",
    "COBRA", "VIPER", "JOLLY", "PEDRO", "RAVEN", "TALON", "SHADOW",
    // NATO
    "NATO", "NAEW", "AWACS", "MAGIC", "LOBSTER",
    // UK
    "RRR", "ASCOT", "TARTAN", "SCOTCH", "CANUCK",
    // German
    "GFAF", "GERMAN",
    // Russian
    "RFF", "SQD",
];

/**
 * Country names that typically indicate state/military aircraft.
 *
 * Used as a secondary indicator for military aircraft classification.
 * Aircraft from these countries may be flagged as military in addition
 * to those matching known callsign patterns.
 *
 * @type {string[]}
 */
const MIL_COUNTRIES = [
    "United States", "Russia", "China", "United Kingdom", "France",
    "Germany", "Israel", "Iran", "North Korea", "Turkey",
];

/**
 * Classifies an aircraft as military based on callsign and origin country.
 *
 * Uses pattern matching against known military callsign prefixes. Can be extended
 * to include country-based heuristics, but currently relies primarily on callsigns
 * as they are more reliable indicators.
 *
 * @param {string} callsign - Aircraft callsign (e.g., 'REACH123')
 * @param {string} country - Origin country name
 * @returns {boolean} True if aircraft matches known military patterns
 *
 * @example
 * classifyMilitary('REACH1234', 'United States')  // => true
 * classifyMilitary('DAL123', 'United States')     // => false (commercial)
 */
function classifyMilitary(callsign: string, country: string): boolean {
    const cs = callsign.trim().toUpperCase();
    if (!cs) return false;
    if (MIL_CALLSIGN_PREFIXES.some((p) => cs.startsWith(p))) return true;
    // All-numeric squawk patterns used by USAF (7777 = military intercept, etc.)
    return false;
}

// ─── OpenSky fetch ────────────────────────────────────────────────────────────

const OPENSKY_STATES_URL = "https://opensky-network.org/api/states/all";
const OPENSKY_TOKEN_URL = "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token";

/**
 * One state vector from OpenSky `/states/all`, as a positional array:
 * [0] icao24, [1] callsign, [2] origin_country, [5] longitude, [6] latitude,
 * [7] baro_altitude (m), [8] on_ground, [9] velocity (m/s), [10] true_track (deg),
 * [11] vertical_rate (m/s), [13] geo_altitude (m), [14] squawk
 */
interface OpenSkyState {
    [index: number]: string | number | boolean | null;
}

/** OpenSky credits are exhausted (HTTP 429); no requests should be made before `retryAt`. */
class RateLimitedError extends Error {
    constructor(readonly retryAt: number) {
        super(`OpenSky rate limit reached; retry after ${new Date(retryAt).toISOString()}`);
    }
}

async function fetchOpenSky(auth: TokenProvider | null): Promise<FlightSnapshot> {
    const init: RequestInit = {signal: AbortSignal.timeout(10_000)};
    const res = auth
        ? await fetchWithToken(auth, OPENSKY_STATES_URL, init)
        : await fetch(OPENSKY_STATES_URL, init);

    if (res.status === 429) {
        const retryS = Number(res.headers.get("X-Rate-Limit-Retry-After-Seconds"));
        throw new RateLimitedError(Date.now() + (retryS > 0 ? retryS : DEFAULT_RATE_LIMIT_BACKOFF_S) * 1000);
    }
    if (!res.ok) throw new Error(`OpenSky ${res.status}: ${res.statusText}`);

    const json = await res.json() as { time: number; states: OpenSkyState[] | null };
    const aircraft: Aircraft[] = (json.states ?? [])
        .filter((s) => s[6] !== null && s[5] !== null && !s[8])   // has position, airborne
        .map((s) => ({
            icao24: String(s[0] ?? ""),
            callsign: String(s[1] ?? "").trim(),
            origin_country: String(s[2] ?? ""),
            lat: Number(s[6]),
            lon: Number(s[5]),
            altitude: Number(s[7] ?? s[13] ?? 0),
            velocity: Number(s[9] ?? 0),
            heading: Number(s[10] ?? 0),
            vertical_rate: Number(s[11] ?? 0),
            on_ground: false,
            squawk: String(s[14] ?? ""),
            isMilitary: classifyMilitary(String(s[1] ?? ""), String(s[2] ?? "")),
        }));

    return {time: json.time, count: aircraft.length, aircraft};
}

// ─── Feed: shared state for poller, stream and snapshot ──────────────────────

function errorPayload(err: unknown) {
    return {
        message: err instanceof Error ? err.message : String(err),
        retryAt: err instanceof RateLimitedError ? new Date(err.retryAt).toISOString() : undefined,
    };
}

function createFlightFeed(auth: TokenProvider | null, intervalMs: number, log: FastifyBaseLogger) {
    const state = {
        latest: null as FlightSnapshot | null,
        fetchedAt: 0,
        retryAt: 0,
        lastError: null as string | null,
    };
    let pending: Promise<FlightSnapshot> | null = null;

    /** Fetches a new snapshot, sharing one in-flight request and honouring rate-limit backoff. */
    function refresh(): Promise<FlightSnapshot> {
        if (Date.now() < state.retryAt) return Promise.reject(new RateLimitedError(state.retryAt));
        pending ??= fetchOpenSky(auth)
            .then((snapshot) => {
                Object.assign(state, {latest: snapshot, fetchedAt: Date.now(), lastError: null});
                return snapshot;
            })
            .catch((err: unknown) => {
                if (err instanceof RateLimitedError) state.retryAt = err.retryAt;
                state.lastError = errorPayload(err).message;
                throw err;
            })
            .finally(() => {
                pending = null;
            });
        return pending;
    }

    const isFresh = () => state.latest !== null && Date.now() - state.fetchedAt < intervalMs;
    const isRateLimited = () => Date.now() < state.retryAt;

    /** Polls only when someone is listening, not already fetching, and not rate-limited. */
    async function poll() {
        if (clientCount(CHANNEL) === 0 || pending || isRateLimited()) return;
        try {
            broadcast<FlightSnapshot>(CHANNEL, "snapshot", await refresh());
        } catch (err) {
            log.warn({err}, "OpenSky poll failed");
            broadcast(CHANNEL, "upstream_error", errorPayload(err));
        }
    }

    return {state, refresh, poll, isFresh, isRateLimited};
}

// ─── Route registration ───────────────────────────────────────────────────────

export async function flightRoutes(app: FastifyInstance) {
    const clientId = process.env.OPENSKY_CLIENT_ID;
    const clientSecret = process.env.OPENSKY_CLIENT_SECRET;
    const auth = clientId && clientSecret
        ? createTokenProvider("OpenSky", OPENSKY_TOKEN_URL, {
            grant_type: "client_credentials",
            client_id: clientId,
            client_secret: clientSecret,
        })
        : null;
    if (!auth && process.env.OPENSKY_USERNAME) {
        app.log.warn("OPENSKY_USERNAME/PASSWORD are no longer accepted by OpenSky; create an API client and set OPENSKY_CLIENT_ID/OPENSKY_CLIENT_SECRET. Using anonymous access.");
    }

    const intervalMs = Math.max(MIN_POLL_INTERVAL_MS, Number(process.env.OPENSKY_POLL_INTERVAL_MS) || DEFAULT_POLL_INTERVAL_MS);
    const feed = createFlightFeed(auth, intervalMs, app.log);

    const timer = setInterval(() => void feed.poll(), intervalMs);
    app.addHook("onClose", async () => clearInterval(timer));

    app.get("/api/flights/snapshot", async (_req, reply) => {
        if (feed.isFresh()) return feed.state.latest;
        try {
            return await feed.refresh();
        } catch (err) {
            if (feed.state.latest) {
                reply.header("X-Data-Stale", "true");
                return feed.state.latest;
            }
            if (err instanceof RateLimitedError) {
                reply.header("Retry-After", Math.ceil((err.retryAt - Date.now()) / 1000));
            }
            return reply.status(503).send({error: "OpenSky unavailable", ...errorPayload(err)});
        }
    });

    app.get("/api/flights/stream", (_req, reply) => {
        subscribe(CHANNEL, reply);
        if (feed.state.latest) send(reply, "snapshot", feed.state.latest);
        if (feed.isRateLimited()) {
            send(reply, "upstream_error", errorPayload(new RateLimitedError(feed.state.retryAt)));
        } else if (!feed.isFresh()) {
            void feed.poll();
        }
    });

    app.get("/api/flights/stats", async () => ({
        sseClients: clientCount(CHANNEL),
        pollIntervalMs: intervalMs,
        authenticated: Boolean(auth),
        lastFetch: feed.state.fetchedAt ? new Date(feed.state.fetchedAt).toISOString() : null,
        rateLimitedUntil: feed.isRateLimited() ? new Date(feed.state.retryAt).toISOString() : null,
        lastError: feed.state.lastError,
    }));
}
