import type { EnuPointM, TaxiEdge, TaxiNode } from '../../../src/contracts.js';
import type { SimulationEngine } from './engine.js';
import { createSyntheticTurnaroundConfig } from './synthetic-turnaround.js';

export const SYNTHETIC_TAXI_OUT_DURATION_TICKS = 9000;

/** Fictional outbound route: forward from the pushback endpoint, then hold outside the runway. */
export function createSyntheticDepartureGroundConfig() {
  const config = createSyntheticTurnaroundConfig();
  const start = config.surface!.nodes.find(
    (node) => node.id === 'PUSHBACK-END',
  )!.position;
  const point = (eastM: number, northM: number): EnuPointM => ({
    eastM,
    northM,
    upM: start.upM,
  });
  const turn = point(start.eastM + 60, start.northM);
  const rampCenter = point(turn.eastM, turn.northM - 60);
  const rampTurnEnd = point(turn.eastM + 60, turn.northM - 60);
  const boundary = point(rampTurnEnd.eastM, rampTurnEnd.northM - 100);
  const clearPoint = point(boundary.eastM, boundary.northM - 200);
  const groundCenter = point(clearPoint.eastM + 60, clearPoint.northM);
  const groundTurnEnd = point(groundCenter.eastM, groundCenter.northM - 60);
  const hold = point(-80, groundTurnEnd.northM);
  const strip = config.runways!.physicalRunways[0]!;
  const nodes: TaxiNode[] = [
    { id: 'OUT-RAMP-TURN', position: turn, kind: 'WAYPOINT' },
    { id: 'OUT-RAMP-SOUTH', position: rampTurnEnd, kind: 'WAYPOINT' },
    { id: 'OUT-BOUNDARY', position: boundary, kind: 'RAMP_BOUNDARY' },
    { id: 'OUT-CLEAR', position: clearPoint, kind: 'WAYPOINT' },
    { id: 'OUT-TAXI-EAST', position: groundTurnEnd, kind: 'WAYPOINT' },
    {
      id: 'OUT-HOLD',
      position: hold,
      kind: 'HOLD_POSITION',
      relatedRunwayId: strip.id,
    },
  ];
  const arc = (
    center: EnuPointM,
    startAngle: number,
    sweep: number,
    a: EnuPointM,
    b: EnuPointM,
  ) => {
    const points = Array.from({ length: 13 }, (_, index) => {
      const angle = startAngle + (sweep * index) / 12;
      return point(
        center.eastM + 60 * Math.cos(angle),
        center.northM + 60 * Math.sin(angle),
      );
    });
    points[0] = a;
    points[12] = b;
    return points;
  };
  const paths = [
    [start, turn],
    arc(rampCenter, Math.PI / 2, -Math.PI / 2, turn, rampTurnEnd),
    [rampTurnEnd, boundary],
    [boundary, clearPoint],
    arc(groundCenter, Math.PI, Math.PI / 2, clearPoint, groundTurnEnd),
    [groundTurnEnd, hold],
  ];
  const ids = ['PUSHBACK-END', ...nodes.map((node) => node.id)];
  const edges: TaxiEdge[] = paths.map((centerline, index) => ({
    id: `OUT-edge-${index}`,
    fromNodeId: ids[index]!,
    toNodeId: ids[index + 1]!,
    centerline,
    lengthM:
      index === 1 || index === 4
        ? 30 * Math.PI
        : Math.hypot(
            centerline[1]!.eastM - centerline[0]!.eastM,
            centerline[1]!.northM - centerline[0]!.northM,
          ),
    ...(index === 1 || index === 4
      ? {
          curve: {
            kind: 'CIRCULAR_ARC' as const,
            center: index === 1 ? rampCenter : groundCenter,
            clockwise: index === 1,
          },
        }
      : {}),
    maxGroundSpeedMps: index < 3 ? 3 : 6,
    maxWingspanM: 40,
    controlDomain: index < 3 ? 'RAMP' : 'GROUND',
    conflictZoneIds:
      index < 3
        ? ['DEPARTURE_RAMP_LANE']
        : index === 5
          ? ['DEPARTURE_TAXILANE', 'DEPARTURE_HOLD']
          : ['DEPARTURE_TAXILANE'],
    enabled: true,
  }));
  config.surface!.nodes = [...config.surface!.nodes, ...nodes];
  config.surface!.edges = [...config.surface!.edges, ...edges];
  config.conflictZones = [
    ...config.conflictZones!,
    {
      id: 'DEPARTURE_RAMP_LANE',
      kind: 'TAXILANE',
      incompatibleWith: [
        'PUSHBACK_CORRIDOR_A1',
        'ARRIVAL_RAMP_LANE',
        'ARRIVAL_TAXILANE',
      ],
    },
    {
      id: 'DEPARTURE_TAXILANE',
      kind: 'TAXILANE',
      incompatibleWith: ['DEPARTURE_RAMP_LANE'],
    },
    { id: 'DEPARTURE_HOLD', kind: 'TAXILANE', incompatibleWith: [] },
  ];
  config.departureGround = {
    rampBoundaryNodeId: 'OUT-BOUNDARY',
    holdNodeId: 'OUT-HOLD',
    releaseAfterNodeId: 'OUT-CLEAR',
    runwayDirectionId: 'DEMO-01',
    laneHalfWidthM: 16,
    rampHandoffTicks: 30,
    groundHandoffTicks: 30,
  };
  config.scenarioId = 'SYNTHETIC-TAXI-OUT-01';
  config.airportDatasetId = 'synthetic-departure-ground-v1';
  return config;
}

export function scheduleBusyDepartureLane(engine: SimulationEngine): void {
  engine.scheduleResourceRequest(4000, {
    id: 'outbound-lane-busy',
    aircraftId: 'GROUND-OP',
    resourceIds: ['DEPARTURE_TAXILANE'],
    durationTicks: 100,
    retainUntilReleased: true,
  });
  engine.scheduleResourceRelease(6000, 'outbound-lane-busy');
}
