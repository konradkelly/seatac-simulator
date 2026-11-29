import type {
  AircraftType,
  RunwayPhysical,
  TaxiEdge,
} from '../../../src/contracts.js';
import { describeTaxiEdge } from './taxi-path.js';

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
