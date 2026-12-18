import type {
  EnuPointM,
  Stand,
  TaxiEdge,
  TaxiNode,
} from '../../../src/contracts.js';
import type { EngineConfiguration } from './engine.js';
import type { FlightConfiguration } from './flights.js';
import { createSyntheticDepartureConfig } from './synthetic-departure.js';

export const SYNTHETIC_TRAFFIC_DURATION_TICKS = 17000;

/** Far enough out that opposite-direction departures leave before an arrival gets close. */
const APPROACH_FIX_DISTANCE_M = 8000;
/** Second stand, west of the first; both use the same taxi and ramp lanes. */
const STAND_SPACING_M = 120;

/** Due times are staggered; actual entry, landing, and parking depend on free resources. */
const schedule = [
  { id: 'SIM101', entryTick: 0, stand: 'A1' },
  { id: 'SIM202', entryTick: 750, stand: 'A2' },
  { id: 'SIM303', entryTick: 4200, stand: 'A1' },
] as const;

/** Three fictional flights share one runway, one runway exit, the taxi lanes, and two stands. */
export function createSyntheticTrafficConfig(): EngineConfiguration {
  const { arrival, arrivalGround, turnaroundPushback, ...base } =
    createSyntheticDepartureConfig();
  const { departureGround, departure, ...config } = base;
  const surface = config.surface!;
  const secondStand = addSecondStand(config, arrivalGround!.stand);

  const strip = config.runways!.physicalRunways[0]!;
  const speed = arrival!.type.modeledApproachSpeedMps;
  const approachStart: EnuPointM = {
    eastM: 0,
    northM: strip.endpointB.northM + APPROACH_FIX_DISTANCE_M,
    upM:
      (APPROACH_FIX_DISTANCE_M +
        arrival!.touchdownDistanceM -
        (speed * arrival!.flareSeconds) / 2) *
      Math.tan((3 * Math.PI) / 180),
  };
  const flights = schedule.map(
    ({ id, entryTick, stand }): FlightConfiguration => ({
      arrival: {
        ...arrival!,
        aircraftId: id,
        callsign: id,
        approachStart,
        sequencing: {
          entryTick,
          approachZoneId: 'APPROACH_FIX_19',
          exitHoldZoneId: 'RUNWAY_EXIT_HOLD',
          holdingLegSeconds: 5,
          separationM: 1000,
        },
      },
      arrivalGround:
        stand === 'A1'
          ? arrivalGround!
          : {
              ...arrivalGround!,
              stand: secondStand,
              rampBoundaryNodeId: 'ARRIVAL-RAMP-BOUNDARY-A2',
            },
      turnaroundPushback:
        stand === 'A1'
          ? turnaroundPushback!
          : {
              ...turnaroundPushback!,
              pushbackEdgeIds: turnaroundPushback!.pushbackEdgeIds.map(
                (edgeId) => `${edgeId}-A2`,
              ),
            },
      departureGround: departureGround!,
      departure: departure!,
    }),
  );
  return {
    ...config,
    scenarioId: 'SYNTHETIC-TRAFFIC-01',
    airportDatasetId: 'synthetic-traffic-v1',
    surface,
    conflictZones: [
      ...config.conflictZones!,
      { id: 'APPROACH_FIX_19', kind: 'APPROACH_FIX', incompatibleWith: [] },
      {
        id: 'RUNWAY_EXIT_HOLD',
        kind: 'RUNWAY_EXIT_HOLD',
        incompatibleWith: [],
      },
    ],
    flights,
  };
}

/** Repeat the first stand's lead-in and pushback further west, joining the same lanes. */
function addSecondStand(config: EngineConfiguration, first: Stand): Stand {
  const surface = config.surface!;
  const west = (point: EnuPointM): EnuPointM => ({
    ...point,
    eastM: point.eastM - STAND_SPACING_M,
  });
  const nodeIds = [
    'ARRIVAL-TAXI-TURN',
    'ARRIVAL-RAMP-BOUNDARY',
    'ARRIVAL-STAND-NODE',
    'PUSHBACK-TURN',
    'PUSHBACK-STRAIGHTEN',
    'PUSHBACK-END',
  ];
  const stand: Stand = {
    ...first,
    id: 'DEMO-A2',
    parkingPosition: west(first.parkingPosition),
    entryNodeId: `${first.entryNodeId}-A2`,
    pushbackPathNodeIds: first.pushbackPathNodeIds.map((id) => `${id}-A2`),
    clearanceZoneId: 'ARRIVAL_STAND_A2',
  };
  const nodes = nodeIds.map((id): TaxiNode => {
    const node = surface.nodes.find((item) => item.id === id)!;
    return {
      ...node,
      id: `${id}-A2`,
      position: west(node.position),
      ...(node.relatedStandId ? { relatedStandId: stand.id } : {}),
    };
  });
  const zoneIds: Record<string, string> = {
    ARRIVAL_STAND_A1: 'ARRIVAL_STAND_A2',
    PUSHBACK_CORRIDOR_A1: 'PUSHBACK_CORRIDOR_A2',
  };
  const copied = surface.edges
    .filter(
      (edge) =>
        nodeIds.includes(edge.fromNodeId) && nodeIds.includes(edge.toNodeId),
    )
    .map((edge): TaxiEdge => ({
      ...edge,
      id: `${edge.id}-A2`,
      fromNodeId: `${edge.fromNodeId}-A2`,
      toNodeId: `${edge.toNodeId}-A2`,
      centerline: edge.centerline.map(west),
      ...(edge.curve
        ? { curve: { ...edge.curve, center: west(edge.curve.center) } }
        : {}),
      conflictZoneIds: edge.conflictZoneIds.map((id) => zoneIds[id] ?? id),
    }));
  /** Straight link from an existing junction to the matching point at the second stand. */
  const link = (
    id: string,
    template: string,
    fromNodeId: string,
    toNodeId: string,
  ): TaxiEdge => {
    const all = [...surface.nodes, ...nodes];
    const from = all.find((node) => node.id === fromNodeId)!.position;
    const to = all.find((node) => node.id === toNodeId)!.position;
    return {
      ...surface.edges.find((edge) => edge.id === template)!,
      id,
      fromNodeId,
      toNodeId,
      centerline: [from, to],
      lengthM: Math.abs(to.eastM - from.eastM),
    };
  };
  surface.nodes = [...surface.nodes, ...nodes];
  surface.edges = [
    ...surface.edges,
    ...copied,
    link(
      'ARRIVAL-taxi-in-A2',
      'ARRIVAL-taxi-in',
      'ARRIVAL-TAXI-TURN',
      'ARRIVAL-TAXI-TURN-A2',
    ),
    link('OUT-edge-0-A2', 'OUT-edge-0', 'PUSHBACK-END-A2', 'PUSHBACK-END'),
  ];
  config.conflictZones = [
    ...config.conflictZones!.map((zone) =>
      zone.id === 'DEPARTURE_RAMP_LANE'
        ? {
            ...zone,
            incompatibleWith: [
              ...zone.incompatibleWith,
              'PUSHBACK_CORRIDOR_A2',
            ],
          }
        : zone,
    ),
    { id: 'ARRIVAL_STAND_A2', kind: 'STAND_CLEARANCE', incompatibleWith: [] },
    {
      id: 'PUSHBACK_CORRIDOR_A2',
      kind: 'PUSHBACK_CORRIDOR',
      incompatibleWith: [],
    },
  ];
  return stand;
}
