/**
 * Natural disaster and geological event API routes.
 *
 * Provides real-time data on earthquakes and environmental events from two sources:
 * - **USGS** - Earthquake data with magnitude, depth, and tsunami risk
 * - **NASA EONET** - Environmental and natural events (floods, fires, volcanic activity, etc.)
 *
 * @module routes/disasters
 *
 * @description
 * Routes include:
 * - `/api/disasters/earthquakes` - Recent earthquakes (magnitude ≥4.0)
 * - `/api/disasters/eonet` - Open environmental events from NASA EONET
 *
 * Data is cached with different TTLs based on update frequency:
 * - Earthquakes: 1 minute (high-frequency seismic activity)
 * - EONET events: 5 minutes (slower-moving environmental events)
 *
 * @example
 * // Fetch recent earthquakes
 * const quakes = await fetch('/api/disasters/earthquakes').then(r => r.json());
 *
 * @example
 * // Get current environmental events
 * const events = await fetch('/api/disasters/eonet').then(r => r.json());
 */

import type {FastifyInstance} from "fastify";
import type {Earthquake, EONETEvent} from "@worldmonitor/types";
import {getOrFetch} from "../lib/cache.js";

const TTL_QUAKES = 60_000;       // 1 min — high-frequency updates
const TTL_EONET = 5 * 60_000;   // 5 min

// ─── USGS Earthquakes ─────────────────────────────────────────────────────────

/**
 * Fetches recent earthquake data from the USGS Earthquake Hazards API.
 *
 * Retrieves the latest significant earthquakes (magnitude 4.0+) from around the world.
 * No authentication required. Earthquakes are ordered by most recent first.
 *
 * @async
 * @returns {Promise<Earthquake[]>} Array of earthquake events
 * @throws {Error} If API returns non-2xx status
 *
 * @example
 * const quakes = await fetchEarthquakes();
 * // Returns ~300 earthquakes from the last 30 days (mag >= 4.0)
 */
async function fetchEarthquakes(): Promise<Earthquake[]> {
    const url = new URL("https://earthquake.usgs.gov/fdsnws/event/1/query");
    url.searchParams.set("format", "geojson");
    url.searchParams.set("limit", "300");
    url.searchParams.set("minmagnitude", "4.0");
    url.searchParams.set("orderby", "time");

    const res = await fetch(url.toString());
    const json = await res.json() as { features: USGSFeature[] };

    return json.features.map((f) => ({
        id: f.id,
        mag: f.properties.mag,
        place: f.properties.place,
        time: f.properties.time,
        depth: f.geometry.coordinates[2],
        lat: f.geometry.coordinates[1],
        lon: f.geometry.coordinates[0],
        url: f.properties.url,
        status: f.properties.status,
        tsunami: f.properties.tsunami,
    }));
}

/**
 * GeoJSON feature from USGS Earthquake API response.
 * @interface USGSFeature
 * @property {string} id - Unique earthquake identifier (e.g., 'us7000...')
 * @property {Object} properties - Earthquake metadata
 * @property {number} properties.mag - Magnitude on Richter scale
 * @property {string} properties.place - Location description
 * @property {number} properties.time - Unix timestamp (milliseconds)
 * @property {string} properties.url - Link to USGS earthquake page
 * @property {string} properties.status - Review status (automatic, reviewed, deleted)
 * @property {number} properties.tsunami - Tsunami warning flag (0 or 1)
 * @property {Object} geometry - GeoJSON geometry
 * @property {[number, number, number]} geometry.coordinates - [longitude, latitude, depth_km]
 */
interface USGSFeature {
    id: string;
    properties: {
        mag: number;
        place: string;
        time: number;
        url: string;
        status: string;
        tsunami: number;
    };
    geometry: { coordinates: [number, number, number] };
}

// ─── NASA EONET ───────────────────────────────────────────────────────────────

/**
 * Fetches open environmental events from NASA's EONET (Earth Observation Natural Event Tracking).
 *
 * Retrieves various natural events including fires, floods, severe storms, volcanic activity,
 * and other significant environmental phenomena. Only returns events with open status
 * from the last 30 days. No authentication required.
 *
 * @async
 * @returns {Promise<EONETEvent[]>} Array of environmental events
 * @throws {Error} If API returns non-2xx status
 *
 * @note EONET geometry entries are tracked over time; this function uses the most recent geometry
 *
 * @example
 * const events = await fetchEONET();
 * // Returns ~100 open environmental events from the last 30 days
 */
async function fetchEONET(): Promise<EONETEvent[]> {
    const url = "https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=100&days=30";
    const res = await fetch(url);
    const json = await res.json() as { events: EONETRaw[] };

    const events: EONETEvent[] = [];
    console.log('json', json);
    for (const ev of json.events) {
        const geo = ev.geometry.at(-1); // most recent geometry entry
        if (!geo || geo.type !== "Point") continue;
        events.push({
            id: ev.id,
            title: ev.title,
            category: ev.categories[0]?.title ?? "Unknown",
            date: geo.date,
            lat: geo.coordinates[1],
            lon: geo.coordinates[0],
            closed: ev.closed ?? null,
        });
    }
    return events;
}

interface EONETRaw {
    id: string;
    title: string;
    closed?: string;
    categories: { id: string; title: string }[];
    geometry: {
        date: string;
        type: string;
        coordinates: [number, number];
    }[];
}

// ─── Route registration ───────────────────────────────────────────────────────

export async function disasterRoutes(app: FastifyInstance) {
    app.get("/api/disasters/earthquakes", async () =>
        getOrFetch("earthquakes", TTL_QUAKES, fetchEarthquakes)
    );

    app.get("/api/disasters/eonet", async () =>
        getOrFetch("eonet", TTL_EONET, fetchEONET)
    );
}