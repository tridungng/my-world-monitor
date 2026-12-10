import {useRef, useState, useMemo, useCallback, type MouseEvent} from "react";

import {useWindowSize} from "./hooks/useWindowSize";
import {useProjection} from "./hooks/useProjection";
import {useZoom} from "./hooks/useZoom";
import {useMapDataQueries} from "./hooks/useMapDataQueries";
import {useFilteredData} from "./hooks/useFilteredData";
import {useMapCursorTracking} from "./hooks/useMapCursorTracking";
import {useDataStatusMapping} from "./hooks/useDataStatusMapping";
// Week 3 — SSE hook stays separate (not a TanStack query)
import {useFlightStream} from "./hooks/useFlightData";
import {useConflictHotspots, useConflictEvents} from "./hooks/useConflictData";
import {useMapStore} from "./store/useMapStore";
import {useShallow} from "zustand/react/shallow";

import {TopBar} from "./components/TopBar";
import {Sidebar} from "./components/Sidebar";
import {ZoomControls} from "./components/ZoomControls";
import {StatusBar} from "./components/StatusBar";
import {LoadingOverlay} from "./components/LoadingOverlay";
import {EconomicPanel} from "./components/EconomicPanel";
import {ConflictPanel} from "./components/ConflictPanel";

import {MapLayers} from "./components/MapLayers";
import {MapTooltip} from "./components/MapTooltip";
import {BasesLayer} from "./layers/BasesLayer";
import {
    FlightsCanvas,
    useAircraftIndex,
    pickAircraft,
    flightTooltip,
    flightSelection,
} from "./layers/FlightsCanvas";
import type {Aircraft, ConflictEvent, ConflictHotspot} from "@worldmonitor/types";

const GLOBAL_STYLES = `
  @import url('https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@300;400;600;700&display=swap');
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  ::-webkit-scrollbar { width: 4px; }
  ::-webkit-scrollbar-track { background: #03080f; }
  ::-webkit-scrollbar-thumb { background: #1a3a5c; border-radius: 2px; }
  .country-path { transition: fill 0.15s; cursor: pointer; }
  .country-path:hover { fill: rgba(56,189,248,0.15) !important; }
  @keyframes scan  { 0%{transform:translateY(-100%)} 100%{transform:translateY(100vh)} }
  @keyframes blink { 0%,49%{opacity:1} 50%,100%{opacity:0} }
  .scan-line { animation: scan 8s linear infinite; pointer-events: none; }
  @keyframes wm-pulse-strong { from{transform:scale(1)} to{transform:scale(1.35)} }
  @keyframes wm-pulse-soft   { from{transform:scale(1)} to{transform:scale(1.15)} }
  @keyframes wm-blink        { from{stroke-opacity:.9} to{stroke-opacity:.3} }
  .wm-pulse-strong, .wm-pulse-soft { transform-box: fill-box; transform-origin: center; }
  .wm-pulse-strong { animation: wm-pulse-strong 1s ease-in-out infinite alternate; }
  .wm-pulse-soft   { animation: wm-pulse-soft 1s ease-in-out infinite alternate; }
  .wm-blink        { animation: wm-blink 1s ease-in-out infinite alternate; }
  @media (prefers-reduced-motion: reduce) {
    .scan-line, .wm-pulse-strong, .wm-pulse-soft, .wm-blink { animation: none; }
  }
  input[type=range] { height: 3px; cursor: pointer; }
`;

const SIDEBAR_W = 280;
const TOPBAR_H = 48;
const NO_HOTSPOTS: ConflictHotspot[] = [];
const NO_EVENTS: ConflictEvent[] = [];
const NO_AIRCRAFT: Aircraft[] = [];
const LAYER_STYLE = {position: "absolute", inset: 0, display: "block"} as const;

export default function WorldMonitor() {
    const svgRef = useRef<SVGSVGElement>(null);
    const stageRef = useRef<HTMLDivElement | null>(null);
    const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null);
    const [winW, winH] = useWindowSize();
    const [hoveredFlight, setHoveredFlight] = useState<string | null>(null);

    const {
        sidebarOpen,
        layers,
        tooltip,
        selected,
        showMilitaryFlightsOnly,
    } = useMapStore(useShallow((s) => ({
            sidebarOpen: s.sidebarOpen,
            layers: s.layers,
            tooltip: s.tooltip,
        selected: s.selected,
            showMilitaryFlightsOnly: s.showMilitaryFlightsOnly,
    })));

    const mapW = winW - (sidebarOpen ? SIDEBAR_W : 0);
    const mapH = winH - TOPBAR_H;

    const {projection, pathGen, graticule, sphere} = useProjection(mapW, mapH);
    const {transform, zoomIn, zoomOut, zoomReset} = useZoom(stageEl);

    // ── Week 1 + 2 data ─────────────────────────────────────────────────────────
    const {countries, cables, basesData, quakes, eonetData, statuses} = useMapDataQueries();
    const {
        filteredBases,
        filteredQuakes,
        filteredEONET,
        uniqueBranches
    } = useFilteredData(basesData, quakes, eonetData);
    const {handleMouseMove} = useMapCursorTracking(stageRef, projection, transform);
    const dataStatus = useDataStatusMapping(statuses);

    // ── Week 3: flights (SSE) + conflict ────────────────────────────────────────
    const {aircraft} = useFlightStream();
    const {data: hotspots, status: hStatus} = useConflictHotspots();
    const {data: conflictEvents} = useConflictEvents();

    const filteredAircraft = useMemo(() =>
            showMilitaryFlightsOnly
                ? aircraft.filter((a) => a.isMilitary)
                : aircraft,
        [aircraft, showMilitaryFlightsOnly]
    );

    const aircraftIndex = useAircraftIndex(layers.flights ? filteredAircraft : NO_AIRCRAFT, projection);

    const setStage = useCallback((el: HTMLDivElement | null) => {
        stageRef.current = el;
        setStageEl(el);
    }, []);

    const flightAt = (e: MouseEvent) => {
        // Bases are drawn above the flights and take precedence
        if ((e.target as Element).closest("[data-overlay]")) return null;
        const rect = stageRef.current?.getBoundingClientRect();
        if (!rect) return null;
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const hit = pickAircraft(aircraftIndex, transform, x, y);
        return hit && {hit, x, y};
    };

    // Flights live on a canvas, so hover/click are hit-tested here instead of per element
    const handleStageMouseMove = (e: MouseEvent<HTMLDivElement>) => {
        handleMouseMove(e);
        const found = flightAt(e);
        const {setTooltip} = useMapStore.getState();
        if (found) {
            setTooltip(flightTooltip(found.hit, found.x, found.y));
            setHoveredFlight(found.hit.ac.icao24);
        } else if (hoveredFlight) {
            setTooltip(null);
            setHoveredFlight(null);
        }
    };

    const handleStageClickCapture = (e: MouseEvent<HTMLDivElement>) => {
        const found = flightAt(e);
        if (!found) return;
        e.stopPropagation();
        useMapStore.getState().setSelected(flightSelection(found.hit.ac));
    };

    // Merge week 3 conflict status into the existing dataStatus object
    const fullStatus = {
        ...dataStatus,
        conflict: hStatus === "success" ? "ok" : hStatus === "error" ? "error" : "loading",
    };


    // ── Render ───────────────────────────────────────────────────────────────────
    return (
        <div style={{
            fontFamily: "'JetBrains Mono', monospace",
            background: "#03080f",
            color: "#94b8d4",
            height: "100vh",
            display: "flex",
            flexDirection: "column",
            overflow: "hidden"
        }}>
            <style>{GLOBAL_STYLES}</style>

            <TopBar
                status={fullStatus}
                baseCount={filteredBases.length}
                cableCount={cables?.features?.length ?? "…"}
                nationCount={countries?.features?.length ?? "…"}
                quakeCount={filteredQuakes.length}
            />

            <div style={{flex: 1, display: "flex", overflow: "hidden"}}>
                {sidebarOpen && (
                    <Sidebar
                        uniqueBranches={uniqueBranches}
                        baseCount={filteredBases.length}
                        earthquakes={filteredQuakes}
                        eonet={filteredEONET}
                    />
                )}

                {/* ── Map canvas ── */}
                <div style={{flex: 1, position: "relative", overflow: "hidden", background: "#03080f"}}>
                    <div className="scan-line" style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        right: 0,
                        height: 2,
                        background: "linear-gradient(90deg, transparent, rgba(56,189,248,0.07), transparent)",
                        zIndex: 10
                    }}/>

                    <div
                        ref={setStage}
                        style={{position: "relative", width: mapW, height: mapH, cursor: hoveredFlight ? "pointer" : "grab"}}
                        onMouseMove={handleStageMouseMove}
                        onMouseLeave={() => {
                            useMapStore.getState().setTooltip(null);
                            setHoveredFlight(null);
                        }}
                        onClickCapture={handleStageClickCapture}
                    >
                        <svg ref={svgRef} width={mapW} height={mapH} style={LAYER_STYLE}>
                            <g transform={`translate(${transform.x},${transform.y}) scale(${transform.k})`}>
                                <MapLayers
                                    pathGen={pathGen as (geo: unknown) => string | null}
                                    graticule={graticule}
                                    sphere={sphere as GeoJSON.Geometry}
                                    countries={countries}
                                    cables={cables}
                                    quakes={quakes ?? NO_EVENTS}
                                    eonetData={eonetData ?? NO_EVENTS}
                                    filteredQuakes={filteredQuakes}
                                    filteredEONET={filteredEONET}
                                    hotspots={hotspots ?? NO_HOTSPOTS}
                                    conflictEvents={conflictEvents ?? NO_EVENTS}
                                    projection={projection}
                                    svgRef={svgRef}
                                    scale={transform.k}
                                />
                            </g>
                        </svg>

                        {layers.flights && (
                            <FlightsCanvas
                                index={aircraftIndex}
                                transform={transform}
                                width={mapW}
                                height={mapH}
                                selectedIcao24={selected?.icao24 as string | undefined}
                            />
                        )}

                        {/* Above the canvas; only painted shapes receive pointer events */}
                        <svg width={mapW} height={mapH} style={{...LAYER_STYLE, pointerEvents: "none"}}>
                            {layers.bases && (
                                <g
                                    transform={`translate(${transform.x},${transform.y}) scale(${transform.k})`}
                                    style={{pointerEvents: "visiblePainted"}}
                                    data-overlay
                                >
                                    <BasesLayer
                                        bases={filteredBases}
                                        projection={projection}
                                        svgRef={svgRef}
                                        scale={transform.k}
                                    />
                                </g>
                            )}
                            {tooltip && <MapTooltip tooltip={tooltip} transform={{x: 0, y: 0, k: 1}}/>}
                        </svg>
                    </div>

                    <ZoomControls onZoomIn={zoomIn} onZoomOut={zoomOut} onReset={zoomReset}/>

                    <StatusBar
                        scale={transform.k}
                        cableCount={cables?.features?.length ?? "…"}
                        nationCount={countries?.features?.length ?? "…"}
                    />

                    <LoadingOverlay entries={[
                        {label: "Countries", status: fullStatus.countries},
                        {label: "Cables", status: fullStatus.cables},
                        {label: "Bases", status: fullStatus.bases},
                        {label: "Earthquakes", status: fullStatus.earthquakes},
                        {label: "EONET", status: fullStatus.eonet},
                        {label: "Conflict", status: fullStatus.conflict},
                    ]}/>

                    {/* ── Slide-in panels — only one open at a time (enforced in TopBar) ── */}
                    <EconomicPanel/>
                    <ConflictPanel/>
                </div>
            </div>
        </div>
    );
}