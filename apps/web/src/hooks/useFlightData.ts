import {useEffect, useState} from "react";
import type {Aircraft, FlightSnapshot} from "@worldmonitor/types";
import {useMapStore} from "../store/useMapStore";

const STREAM_URL = "/api/flights/stream";
const RECONNECT_DELAY_MS = 15_000;

export interface FlightUpstreamError {
    message: string;
    retryAt?: string;
}

/**
 * Subscribes to the flights SSE stream.
 *
 * EventSource reconnects on its own after network drops (readyState CONNECTING);
 * we only reconnect manually when the browser gives up (readyState CLOSED, e.g. the
 * server answered with an error status). Upstream (OpenSky) failures arrive as
 * `upstream_error` events and keep the last aircraft on screen.
 */
export function useFlightStream() {
    const [aircraft, setAircraft] = useState<Aircraft[]>([]);
    const [lastUpdate, setLastUpdate] = useState<number | null>(null);
    const [upstreamError, setUpstreamError] = useState<FlightUpstreamError | null>(null);

    useEffect(() => {
        const {setFlightStreamStatus, setFlightCount} = useMapStore.getState();
        let es: EventSource | null = null;
        let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
        let disposed = false;

        const connect = () => {
            if (disposed) return;
            setFlightStreamStatus("connecting");
            es = new EventSource(STREAM_URL);

            es.addEventListener("snapshot", (e: MessageEvent<string>) => {
                try {
                    const snap: FlightSnapshot = JSON.parse(e.data);
                    setAircraft(snap.aircraft);
                    setLastUpdate(snap.time);
                    setFlightCount(snap.count);
                    setUpstreamError(null);
                    setFlightStreamStatus("live");
                } catch { /* ignore malformed payloads */
                }
            });

            es.addEventListener("upstream_error", (e: MessageEvent<string>) => {
                try {
                    setUpstreamError(JSON.parse(e.data));
                } catch {
                    setUpstreamError({message: "Flight data unavailable"});
                }
                setFlightStreamStatus("error");
            });

            es.onerror = () => {
                if (!es || es.readyState !== EventSource.CLOSED) {
                    setFlightStreamStatus("connecting"); // browser is retrying by itself
                    return;
                }
                setFlightStreamStatus("error");
                es.close();
                clearTimeout(reconnectTimer);
                reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
            };
        };

        connect();
        return () => {
            disposed = true;
            clearTimeout(reconnectTimer);
            es?.close();
            setFlightStreamStatus("idle");
        };
    }, []);

    return {aircraft, lastUpdate, upstreamError};
}
