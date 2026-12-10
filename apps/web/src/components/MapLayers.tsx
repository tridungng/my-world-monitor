import {memo} from "react";
import type {GeoProjection} from "d3";

import {useMapStore} from "../store/useMapStore";
import {GraticuleLayer} from "../layers/GraticuleLayer";
import {CountriesLayer} from "../layers/CountriesLayer";
import {CablesLayer} from "../layers/CablesLayer";
import {EarthquakeLayer} from "../layers/EarthquakeLayer";
import {ENONETLayer} from "../layers/ENONETLayer";
import {ConflictLayer} from "../layers/ConflictLayer";
import type {Earthquake, EONETEvent} from "@worldmonitor/types";

interface MapLayersProps {
    pathGen: (geo: unknown) => string | null;
    graticule: unknown;
    sphere: any;
    countries: any;
    cables: any;
    quakes: any[] | Earthquake[];
    eonetData: any[] | EONETEvent[];
    filteredQuakes: any[];
    filteredEONET: any[];
    hotspots: any[];
    conflictEvents: any[];
    projection: GeoProjection;
    svgRef: React.RefObject<SVGSVGElement>;
    scale: number;
}

/** SVG layers drawn beneath the flights canvas. */
export const MapLayers = memo(function MapLayers({
                              pathGen,
                              graticule,
                              sphere,
                              countries,
                              cables,
                              filteredQuakes,
                              filteredEONET,
                              hotspots,
                              conflictEvents,
                              projection,
                              svgRef,
                              scale,
                          }: MapLayersProps) {
    const layers = useMapStore((s) => s.layers);

    return (
        <>
            {/* Sphere + defs always rendered (required by other layers) */}
            <GraticuleLayer
                pathGen={pathGen as (geo: unknown) => string | null}
                graticule={graticule as any}
                sphere={sphere as any}
            />

            {layers.countries && countries && (
                <CountriesLayer data={countries} pathGen={pathGen as never} svgRef={svgRef as never}/>
            )}

            {layers.cables && cables && (
                <CablesLayer data={cables} pathGen={pathGen as never} svgRef={svgRef as never} scale={scale}/>
            )}

            {/* Week 3 — conflict zones (behind disaster + flight layers) */}
            {layers.conflict && (hotspots || conflictEvents) && (
                <ConflictLayer
                    hotspots={hotspots ?? []}
                    events={conflictEvents ?? []}
                    projection={projection}
                    svgRef={svgRef as never}
                    scale={scale}
                />
            )}

            {/* Week 2: disaster layers beneath bases */}
            {layers.earthquakes && filteredQuakes.length > 0 && (
                <EarthquakeLayer
                    quakes={filteredQuakes}
                    projection={projection}
                    svgRef={svgRef as never}
                    scale={scale}
                />
            )}

            {layers.eonet && filteredEONET.length > 0 && (
                <ENONETLayer
                    events={filteredEONET}
                    projection={projection}
                    svgRef={svgRef as never}
                    scale={scale}
                />
            )}

        </>
    );
});
