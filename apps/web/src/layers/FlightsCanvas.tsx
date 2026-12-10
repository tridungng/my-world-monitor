import {useEffect, useMemo, useRef} from "react";
import {quadtree, type GeoProjection, type Quadtree, type ZoomTransform} from "d3";
import type {Aircraft} from "@worldmonitor/types";
import {altitudeColor, velocityToKnots, metresToFeet} from "../constants/layers";
import type {SelectedFeature, TooltipState} from "../store/useMapStore";

const MILITARY_COLOR = "#f59e0b";

export interface ProjectedAircraft {
    ac: Aircraft;
    x: number;
    y: number;
    color: string;
}

export interface AircraftIndex {
    points: ProjectedAircraft[];
    tree: Quadtree<ProjectedAircraft>;
}

/** Plane size in map units: 5px on screen at zoom 1, growing to at most 10px. */
export const planeSize = (k: number) => Math.min(4 + k, 10) / k;

/** Projects aircraft once per snapshot and indexes them for hit testing. */
export function useAircraftIndex(aircraft: Aircraft[], projection: GeoProjection): AircraftIndex {
    return useMemo(() => {
        const points: ProjectedAircraft[] = [];
        for (const ac of aircraft) {
            const pt = projection([ac.lon, ac.lat]);
            if (!pt) continue;
            points.push({ac, x: pt[0], y: pt[1], color: ac.isMilitary ? MILITARY_COLOR : altitudeColor(ac.altitude)});
        }
        // Military last so they draw on top
        points.sort((a, b) => Number(a.ac.isMilitary) - Number(b.ac.isMilitary));
        const tree = quadtree<ProjectedAircraft>().x((p) => p.x).y((p) => p.y).addAll(points);
        return {points, tree};
    }, [aircraft, projection]);
}

/** Finds the aircraft under a screen-space point (relative to the map element). */
export function pickAircraft(index: AircraftIndex, t: ZoomTransform, sx: number, sy: number) {
    const [x, y] = t.invert([sx, sy]);
    return index.tree.find(x, y, planeSize(t.k) * 1.5) ?? null;
}

export function flightTooltip(p: ProjectedAircraft, x: number, y: number): TooltipState {
    const {ac} = p;
    return {
        x,
        y,
        content: ac.callsign || ac.icao24,
        sub: `${ac.origin_country} · ${metresToFeet(ac.altitude).toLocaleString()}ft · ${velocityToKnots(ac.velocity)}kts`,
        type: "flight",
        color: p.color,
    };
}

export function flightSelection(ac: Aircraft): SelectedFeature {
    return {
        name: ac.callsign || ac.icao24,
        icao24: ac.icao24,
        country: ac.origin_country,
        altitude: `${metresToFeet(ac.altitude).toLocaleString()} ft`,
        speed: `${velocityToKnots(ac.velocity)} kts`,
        heading: `${Math.round(ac.heading)}°`,
        vrate: `${ac.vertical_rate > 0 ? "+" : ""}${Math.round(ac.vertical_rate)} m/s`,
        military: ac.isMilitary ? "YES ✦" : "No",
        squawk: ac.squawk || "—",
    };
}

// Plane outline pointing "up" (north), in units of plane size: body + wings + tail
const BODY: [number, number][] = [[0, -1], [0.275, 0.6], [0, 0.3], [-0.275, 0.6]];
const WINGS: [number, number][][] = [[[-0.55, 0], [0.55, 0]], [[-0.19, 0.45], [0.19, 0.45]]];

function addPlane(body: Path2D, wings: Path2D, p: ProjectedAircraft, size: number) {
    const rad = (p.ac.heading * Math.PI) / 180;
    const cos = Math.cos(rad) * size;
    const sin = Math.sin(rad) * size;
    const tx = (u: number, v: number) => p.x + u * cos - v * sin;
    const ty = (u: number, v: number) => p.y + u * sin + v * cos;

    BODY.forEach(([u, v], i) => (i ? body.lineTo(tx(u, v), ty(u, v)) : body.moveTo(tx(u, v), ty(u, v))));
    body.closePath();
    for (const [[u1, v1], [u2, v2]] of WINGS) {
        wings.moveTo(tx(u1, v1), ty(u1, v1));
        wings.lineTo(tx(u2, v2), ty(u2, v2));
    }
}

interface Props {
    index: AircraftIndex;
    transform: ZoomTransform;
    width: number;
    height: number;
    selectedIcao24?: string;
}

/**
 * Draws aircraft on a canvas stacked between the SVG layers. ~10k SVG nodes made
 * every re-render expensive; here a redraw is a handful of batched path fills.
 */
export function FlightsCanvas({index, transform, width, height, selectedIcao24}: Props) {
    const canvasRef = useRef<HTMLCanvasElement>(null);

    useEffect(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d");
        if (!canvas || !ctx) return;

        const frame = requestAnimationFrame(() => {
            const dpr = window.devicePixelRatio || 1;
            if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
                canvas.width = Math.round(width * dpr);
                canvas.height = Math.round(height * dpr);
            }
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, canvas.width, canvas.height);

            const {k, x, y} = transform;
            ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * x, dpr * y);

            const size = planeSize(k);
            // Skip planes outside the viewport (in map units, with a margin)
            const [x0, y0] = transform.invert([-20, -20]);
            const [x1, y1] = transform.invert([width + 20, height + 20]);

            const bodies = new Map<string, Path2D>();
            const wings = new Map<string, Path2D>();
            const rings = new Path2D();
            let selected: ProjectedAircraft | undefined;

            for (const p of index.points) {
                if (p.x < x0 || p.x > x1 || p.y < y0 || p.y > y1) continue;
                if (!bodies.has(p.color)) {
                    bodies.set(p.color, new Path2D());
                    wings.set(p.color, new Path2D());
                }
                addPlane(bodies.get(p.color)!, wings.get(p.color)!, p, size);
                if (p.ac.isMilitary) {
                    rings.moveTo(p.x + size * 1.8, p.y);
                    rings.arc(p.x, p.y, size * 1.8, 0, Math.PI * 2);
                }
                if (p.ac.icao24 === selectedIcao24) selected = p;
            }

            for (const [color, path] of bodies) {
                const military = color === MILITARY_COLOR;
                ctx.globalAlpha = military ? 1 : 0.75;
                ctx.fillStyle = color;
                ctx.fill(path);
                ctx.globalAlpha = 0.6;
                ctx.strokeStyle = color;
                ctx.lineWidth = size * 0.18;
                ctx.stroke(wings.get(color)!);
            }

            ctx.globalAlpha = 0.5;
            ctx.strokeStyle = MILITARY_COLOR;
            ctx.lineWidth = 0.4 / k;
            ctx.stroke(rings);

            if (selected) {
                ctx.globalAlpha = 0.7;
                ctx.strokeStyle = "#fff";
                ctx.lineWidth = 0.5 / k;
                ctx.beginPath();
                ctx.arc(selected.x, selected.y, size * 2.2, 0, Math.PI * 2);
                ctx.stroke();
            }
            ctx.globalAlpha = 1;
        });
        return () => cancelAnimationFrame(frame);
    }, [index, transform, width, height, selectedIcao24]);

    return (
        <canvas
            ref={canvasRef}
            style={{position: "absolute", inset: 0, width, height, pointerEvents: "none"}}
        />
    );
}
