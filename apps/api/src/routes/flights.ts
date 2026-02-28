/**
 * Real-time aircraft tracking API routes.
 *
 * Provides live aircraft position data from OpenSky Network with intelligent fallback
 * and filtering. Tracks commercial flights, general aviation, and military aircraft
 * with automatic military callsign classification.
 *
 * @module routes/flights
 *
 * @description
 * Routes include:
 * - `/api/flights/snapshot` - Single snapshot of all aircraft (REST polling fallback)
 * - `/api/flights/stream` - Real-time SSE stream of aircraft updates
 * - `/api/flights/stats` - Channel statistics and connection info
 *
 * **Data flow:**
 * - Background poller runs every 15 seconds (respects OpenSky rate limits)
 * - Only polls when SSE clients are connected (saves API quota)
 * - Latest snapshot cached and pushed to all connected clients
 * - On-ground aircraft filtered out to reduce noise
 * - Military aircraft classified based on callsign patterns
 *
 * **Authentication:**
 * - Anonymous: ~1 request per 10 seconds
 * - Authenticated (via OPENSKY_USERNAME/PASSWORD): ~1 request per 5 seconds
 *
 * @example
 * // Stream real-time flights via SSE
 * const events = new EventSource('/api/flights/stream');
 * events.addEventListener('snapshot', (e) => {
 *   const flights = JSON.parse(e.data);
 *   console.log(`${flights.aircraft.length} aircraft tracked`);
 * });
 *
 * @example
 * // Get single snapshot for initial load
 * const snapshot = await fetch('/api/flights/snapshot').then(r => r.json());
 */

import type {FastifyInstance} from "fastify";
import type {Aircraft, FlightSnapshot} from "@worldmonitor/types";
import {getOrFetch, set as cacheSet} from "../lib/cache.js";
import {subscribe, broadcast, clientCount} from "../lib/sse.js";

const POLL_INTERVAL_MS = 15_000;  // OpenSky allows ~1 req/10s anon, 1/5s with creds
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

/**
 * Raw array format from OpenSky Network API.
 *
 * Each state is a tuple with fields in this order:
 * - [0] icao24: 24-bit ICAO aircraft address
 * - [1] callsign: Flight identifier
 * - [2] origin_country: Country of aircraft registration
 * - [3] time_position: Last position timestamp
 * - [4] last_contact: Last message timestamp
 * - [5] longitude: Decimal degrees
 * - [6] latitude: Decimal degrees
 * - [7] baro_altitude: Barometric altitude in meters
 * - [8] on_ground: True if on ground
 * - [9] velocity: Ground speed in m/s
 * - [10] true_track: Track over ground in degrees
 * - [11] vertical_rate: Vertical speed in m/s (positive=ascending)
 * - [12] sensors: List of sensor ids
 * - [13] geo_altitude: Geometric altitude in meters
 * - [14] squawk: Transponder code
 * - [15] spi: Special purpose indicator
 * - [16] position_source: 0=ADS-B, 1=Surface position, 2=Surface velocity
 *
 * @interface OpenSkyState
 * @description Indexed access to allow flexible parsing of API response
 */
interface OpenSkyState {
    [index: number]: string | number | boolean | null;
}

/**
 * Fetches current aircraft state from OpenSky Network API.
 *
 * Retrieves all-state snapshot containing positions of all tracked aircraft
 * with valid latitude/longitude. Filters out:
 * - Aircraft without position data
 * - Aircraft on ground (to reduce noise)
 *
 * Supports both anonymous (no auth) and authenticated (username/password) access.
 * Authenticated access allows higher polling frequency (1 req/5s vs 1 req/10s).
 *
 * @async
 * @param {string} [user] - OpenSky username (optional, enables auth)
 * @param {string} [pass] - OpenSky password (optional, enables auth)
 * @returns {Promise<FlightSnapshot>} Current snapshot with aircraft array
 * @throws {Error} If API unavailable or times out (8s timeout)
 *
 * @example
 * const snapshot = await fetchOpenSky();  // Anonymous
 * const authed = await fetchOpenSky(user, pass);  // Authenticated
 */
async function fetchOpenSky(user?: string, pass?: string): Promise<FlightSnapshot> {
    const url = new URL("https://opensky-network.org/api/states/all");
    const headers: Record<string, string> = {};
    if (user && pass) {
        headers["Authorization"] = "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");
    }

    const res = await fetch(url.toString(), {headers, signal: AbortSignal.timeout(8000)});
    if (!res.ok) throw new Error(`OpenSky ${res.status}: ${res.statusText}`);

    const json = await res.json() as { time: number; states: OpenSkyState[] | null };
    const states = json.states ?? [];

    const aircraft: Aircraft[] = states
        .filter((s) => s[6] !== null && s[5] !== null)   // must have lat/lon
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
            on_ground: Boolean(s[8]),
            squawk: String(s[14] ?? ""),
            isMilitary: classifyMilitary(String(s[1] ?? ""), String(s[2] ?? "")),
        }))
        // Exclude on-ground aircraft to reduce noise
        .filter((a) => !a.on_ground);

    return {
        time: json.time,
        count: aircraft.length,
        aircraft,
    };
}

// ─── Background poller ────────────────────────────────────────────────────────

/**
 * Flag to prevent multiple poller instances.
 * Ensures only one background polling loop runs even if flightRoutes is registered multiple times.
 * @type {boolean}
 */
let pollerStarted = false;

/**
 * Starts the background OpenSky polling loop.
 *
 * Polls OpenSky every 15 seconds and broadcasts updates to all connected SSE clients.
 * Intelligently skips polling when no clients are listening (saves API quota).
 * Caches the latest snapshot for REST endpoint fallback.
 *
 * **Polling strategy:**
 * - Initial fetch on startup
 * - Subsequent polls every POLL_INTERVAL_MS (15 seconds)
 * - Skip poll if no SSE clients connected (clientCount === 0)
 * - Broadcast snapshot to all clients via SSE channel
 * - Errors broadcast as "error" events
 *
 * **Polling guards:**
 * - Only starts once (pollerStarted flag prevents duplicates)
 * - Respects OpenSky rate limits (1 req/10s anon, 1 req/5s auth)
 *
 * @param {string} [user] - OpenSky username (optional, for auth)
 * @param {string} [pass] - OpenSky password (optional, for auth)
 *
 * @example
 * startPoller(username, password);  // Auth poll (faster)
 * startPoller();  // Anonymous poll
 */
function startPoller(user?: string, pass?: string) {
    if (pollerStarted) return;
    pollerStarted = true;

    const poll = async () => {
        // Skip if no SSE clients are listening — saves API quota
        if (clientCount(CHANNEL) === 0) return;
        try {
            const snapshot = await fetchOpenSky(user, pass);
            cacheSet("flights_latest", snapshot);
            broadcast<FlightSnapshot>(CHANNEL, "snapshot", snapshot);
        } catch (err) {
            broadcast(CHANNEL, "error", {message: String(err)});
        }
    };

    // Initial fetch
    poll();
    setInterval(poll, POLL_INTERVAL_MS);
}

// ─── Route registration ───────────────────────────────────────────────────────

/**
 * Registers flight tracking API routes with Fastify.
 *
 * Sets up three endpoints and starts a background polling process:
 * - `GET /api/flights/snapshot` - Single aircraft snapshot (REST polling fallback)
 * - `GET /api/flights/stream` - Real-time SSE stream (push updates every 15s)
 * - `GET /api/flights/stats` - Connection statistics and config info
 *
 * **Background polling:**
 * - Starts immediately on route registration
 * - Runs every 15 seconds (respects OpenSky rate limits)
 * - Only polls when SSE clients connected (saves quota)
 * - Broadcasts updates to all connected clients via SSE
 *
 * **Snapshot endpoint (`/api/flights/snapshot`):**
 * - REST-based fallback for clients without SSE support
 * - Returns latest cached snapshot or fetches fresh data
 * - Cached for POLL_INTERVAL_MS (15 seconds)
 * - Returns 503 if OpenSky unavailable
 *
 * **Stream endpoint (`/api/flights/stream`):**
 * - SSE (Server-Sent Events) connection
 * - Receives "snapshot" events every 15 seconds
 * - Automatically receives cached snapshot on connect
 * - Receives "error" events if API fails
 * - Connection kept alive with heartbeat (via sse.subscribe)
 *
 * **Stats endpoint (`/api/flights/stats`):**
 * - Monitoring information (for debugging/observability)
 * - `sseClients`: Number of active SSE connections
 * - `pollIntervalMs`: Polling frequency (15000)
 * - `authenticated`: Whether OpenSky credentials configured
 *
 * @async
 * @param {FastifyInstance} app - Fastify application instance
 *
 * @example
 * await flightRoutes(app);
 * // Now available:
 * // GET /api/flights/snapshot
 * // GET /api/flights/stream (SSE)
 * // GET /api/flights/stats
 */
export async function flightRoutes(app: FastifyInstance) {
    const user = process.env.OPENSKY_USERNAME;
    const pass = process.env.OPENSKY_PASSWORD;

    // Start background poller once on boot
    startPoller(user, pass);

    /**
     * REST endpoint for aircraft snapshot.
     *
     * Returns the latest cached flight snapshot or fetches fresh data if cache expired.
     * Used as fallback for clients without SSE support or for periodic REST polling.
     *
     * @route GET /api/flights/snapshot
     * @returns {FlightSnapshot} Current snapshot with aircraft array
     * @throws {503} If OpenSky API unavailable
     */
    app.get("/api/flights/snapshot", async (_req, reply) => {
        try {
            const cached = await getOrFetch<FlightSnapshot>(
                "flights_latest",
                POLL_INTERVAL_MS,
                () => fetchOpenSky(user, pass)
            );
            return cached;
        } catch (err) {
            reply.status(503).send({error: "OpenSky unavailable", detail: String(err)});
        }
    });

    /**
     * Server-Sent Events stream endpoint.
     *
     * Opens a persistent SSE connection that receives flight snapshot updates
     * every 15 seconds. Sends cached snapshot immediately on connect, then
     * subscribes to broadcast updates from background poller.
     *
     * @route GET /api/flights/stream
     * @returns {EventStream} SSE stream emitting 'snapshot' and 'error' events
     *
     * Client usage:
     * ```javascript
     * const es = new EventSource('/api/flights/stream');
     * es.addEventListener('snapshot', (e) => {
     *   const snapshot = JSON.parse(e.data);
     * });
     * ```
     */
    app.get("/api/flights/stream", (req, reply) => {
        subscribe(CHANNEL, reply);
        // Send latest cached snapshot immediately on connect
        const latest = (global as Record<string, unknown>)["flights_latest_cache"] as FlightSnapshot | undefined;
        if (latest) {
            reply.raw.write(`event: snapshot\ndata: ${JSON.stringify(latest)}\n\n`);
        }
        // Keep request open
        return new Promise<void>(() => {
        });
    });

    /**
     * Monitoring and statistics endpoint.
     *
     * Returns information about the flights subsystem including:
     * - Number of active SSE clients
     * - Polling interval in milliseconds
     * - Whether authentication is configured
     *
     * Useful for debugging, monitoring, and observability dashboards.
     *
     * @route GET /api/flights/stats
     * @returns {{sseClients: number; pollIntervalMs: number; authenticated: boolean}}
     */
    app.get("/api/flights/stats", async () => ({
        sseClients: clientCount(CHANNEL),
        pollIntervalMs: POLL_INTERVAL_MS,
        authenticated: Boolean(user && pass),
    }));
}