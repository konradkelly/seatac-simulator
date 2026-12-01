import type { EnuPointM, TaxiEdge } from '../../../src/contracts.js';
import type { SimulationEngine } from './engine.js';
import { createSyntheticDepartureGroundConfig } from './synthetic-departure-ground.js';

export const SYNTHETIC_DEPARTURE_DURATION_TICKS = 9000;

/** Fictional intersection departure: a tangent 60 m entry turn, then northbound climb-out. */
export function createSyntheticDepartureConfig() {
  const config = createSyntheticDepartureGroundConfig();
  const hold = config.surface!.nodes.find(
    (node) => node.id === 'OUT-HOLD',
  )!.position;
  const point = (eastM: number, northM: number): EnuPointM => ({
    eastM,
    northM,
    upM: hold.upM,
  });
  const turn = point(-60, hold.northM);
  const center = point(-60, hold.northM + 60);
  const end = point(0, center.northM);
  const strip = config.runways!.physicalRunways[0]!;
  const arc = Array.from({ length: 13 }, (_, index) => {
    const angle = -Math.PI / 2 + (index * Math.PI) / 24;
    return point(
      center.eastM + 60 * Math.cos(angle),
      center.northM + 60 * Math.sin(angle),
    );
  });
  arc[0] = turn;
  arc[12] = end;
  config.surface!.nodes = [
    ...config.surface!.nodes,
    { id: 'LINEUP-TURN', position: turn, kind: 'WAYPOINT' },
    {
      id: 'LINEUP-END',
      position: end,
      kind: 'RUNWAY_ENTRY',
      relatedRunwayId: strip.id,
    },
  ];
  const edges: TaxiEdge[] = [[hold, turn], arc].map((centerline, index) => ({
    id: `LINEUP-edge-${index}`,
    fromNodeId: index === 0 ? 'OUT-HOLD' : 'LINEUP-TURN',
    toNodeId: index === 0 ? 'LINEUP-TURN' : 'LINEUP-END',
    centerline,
    lengthM: index === 0 ? 20 : 30 * Math.PI,
    ...(index === 1
      ? { curve: { kind: 'CIRCULAR_ARC' as const, center, clockwise: false } }
      : {}),
    maxGroundSpeedMps: 4,
    maxWingspanM: 40,
    controlDomain: 'GROUND',
    conflictZoneIds: [strip.protectedZoneId],
    enabled: true,
  }));
  config.surface!.edges = [...config.surface!.edges, ...edges];
  config.runways!.directions = config.runways!.directions.map((direction) =>
    direction.id === 'DEMO-01'
      ? { ...direction, departureEntryNodeIds: ['LINEUP-END'] }
      : direction,
  );
  config.departure = {
    lineupEdgeIds: edges.map((edge) => edge.id),
    lineupHandoffTicks: 30,
    takeoffHandoffTicks: 50,
    takeoffEnabled: true,
    takeoffAccelerationMps2: 2,
    rotationSeconds: 3,
    climbTransitionSeconds: 6,
    exitDistanceBeyondRunwayM: 2000,
  };
  config.scenarioId = 'SYNTHETIC-DEPARTURE-01';
  config.airportDatasetId = 'synthetic-departure-v1';
  return config;
}

/** Reciprocal-direction protection blocks entry, while the outside hold remains usable. */
export function scheduleBusyDepartureRunway(engine: SimulationEngine): void {
  engine.scheduleRunwayReservation(5800, {
    id: 'departure-runway-busy',
    aircraftId: 'RUNWAY-OP',
    runwayDirectionId: 'DEMO-19',
    durationTicks: 100,
    maxWaitTicks: 0,
  });
  engine.scheduleResourceRelease(7000, 'departure-runway-busy');
}
