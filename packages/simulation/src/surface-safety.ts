import type {
  AircraftType,
  RunwayPhysical,
  TaxiEdge,
} from '../../../src/contracts.js';
import { describeTaxiEdge } from './taxi-path.js';

export interface SurfaceBounds {
  minEastM: number;
  maxEastM: number;
  minNorthM: number;
  maxNorthM: number;
}

/** Full-circle arc bounds deliberately overestimate the swept lane area. */
export function taxiEdgesBounds(edges: readonly TaxiEdge[]): SurfaceBounds {
  if (!edges.length) throw new Error('Cannot bound an empty surface path');
  const bounds = edges.map((edge) => {
    const leg = describeTaxiEdge(edge);
    return leg.arc
      ? {
          minEastM: leg.arc.center.eastM - leg.arc.radiusM,
          maxEastM: leg.arc.center.eastM + leg.arc.radiusM,
          minNorthM: leg.arc.center.northM - leg.arc.radiusM,
          maxNorthM: leg.arc.center.northM + leg.arc.radiusM,
        }
      : {
          minEastM: Math.min(leg.start.eastM, leg.end.eastM),
          maxEastM: Math.max(leg.start.eastM, leg.end.eastM),
          minNorthM: Math.min(leg.start.northM, leg.end.northM),
          maxNorthM: Math.max(leg.start.northM, leg.end.northM),
        };
  });
  return {
    minEastM: Math.min(...bounds.map((item) => item.minEastM)),
    maxEastM: Math.max(...bounds.map((item) => item.maxEastM)),
    minNorthM: Math.min(...bounds.map((item) => item.minNorthM)),
    maxNorthM: Math.max(...bounds.map((item) => item.maxNorthM)),
  };
}

export function boundsAreSeparated(
  a: SurfaceBounds,
  b: SurfaceBounds,
  marginM: number,
): boolean {
  return (
    a.maxEastM + marginM < b.minEastM ||
    a.minEastM - marginM > b.maxEastM ||
    a.maxNorthM + marginM < b.minNorthM ||
    a.minNorthM - marginM > b.maxNorthM
  );
}

/** Conservative infinite-strip test, including a full aircraft bounding circle. */
export function assertOutsideRunways(
  edges: readonly TaxiEdge[],
  type: AircraftType,
  runways: readonly RunwayPhysical[],
): void {
  for (const edge of edges) {
    const leg = describeTaxiEdge(edge);
    for (const strip of runways) {
      const heading = Math.atan2(
        strip.endpointB.eastM - strip.endpointA.eastM,
        strip.endpointB.northM - strip.endpointA.northM,
      );
      const lateral = (point: typeof leg.start) =>
        (point.eastM - strip.endpointA.eastM) * Math.cos(heading) -
        (point.northM - strip.endpointA.northM) * Math.sin(heading);
      const values = leg.arc
        ? [
            lateral(leg.arc.center) - leg.arc.radiusM,
            lateral(leg.arc.center) + leg.arc.radiusM,
          ]
        : [lateral(leg.start), lateral(leg.end)];
      const clearance =
        strip.widthM / 2 + Math.hypot(type.lengthM / 2, type.wingspanM / 2);
      if (!(
        Math.min(...values) > clearance || Math.max(...values) < -clearance
      ))
        throw new Error(
          'Surface route must remain fully outside runway protection',
        );
    }
  }
}
