import type { TaxiEdge, TaxiNode } from '../../../src/contracts.js';
import { createSyntheticArrivalConfig } from './synthetic-arrival.js';

export const SYNTHETIC_STAND_DURATION_TICKS = 3600;

export function createSyntheticArrivalToStandConfig() {
  const config = createSyntheticArrivalConfig();
  const hold = config.surface!.nodes.find(
    (node) => node.id === 'ARRIVAL-HOLD',
  )!.position;
  const point = (eastM: number, northM: number) => ({ eastM, northM, upM: 0 });
  const turn = point(hold.eastM - 140, hold.northM);
  const center = point(turn.eastM, turn.northM + 60);
  const boundary = point(turn.eastM - 60, turn.northM + 60);
  const parked = point(boundary.eastM, boundary.northM + 100);
  const nodes: TaxiNode[] = [
    { id: 'ARRIVAL-TAXI-TURN', kind: 'WAYPOINT', position: turn },
    { id: 'ARRIVAL-RAMP-BOUNDARY', kind: 'RAMP_BOUNDARY', position: boundary },
    {
      id: 'ARRIVAL-STAND-NODE',
      kind: 'STAND',
      position: parked,
      relatedStandId: 'DEMO-A1',
    },
  ];
  const arc = Array.from({ length: 13 }, (_, index) => {
    const angle = -Math.PI / 2 - ((index / 12) * Math.PI) / 2;
    return point(
      center.eastM + 60 * Math.cos(angle),
      center.northM + 60 * Math.sin(angle),
    );
  });
  arc[0] = turn;
  arc[12] = boundary;
  const edges: TaxiEdge[] = [
    {
      id: 'ARRIVAL-taxi-in',
      fromNodeId: 'ARRIVAL-HOLD',
      toNodeId: 'ARRIVAL-TAXI-TURN',
      centerline: [hold, turn],
      lengthM: 140,
      maxGroundSpeedMps: 5,
      maxWingspanM: 40,
      controlDomain: 'GROUND',
      conflictZoneIds: ['ARRIVAL_TAXILANE'],
      enabled: true,
    },
    {
      id: 'ARRIVAL-ramp-turn',
      fromNodeId: 'ARRIVAL-TAXI-TURN',
      toNodeId: 'ARRIVAL-RAMP-BOUNDARY',
      centerline: arc,
      curve: { kind: 'CIRCULAR_ARC', center, clockwise: true },
      lengthM: 30 * Math.PI,
      maxGroundSpeedMps: 5,
      maxWingspanM: 40,
      controlDomain: 'GROUND',
      conflictZoneIds: ['ARRIVAL_TAXILANE'],
      enabled: true,
    },
    {
      id: 'ARRIVAL-stand-lead-in',
      fromNodeId: 'ARRIVAL-RAMP-BOUNDARY',
      toNodeId: 'ARRIVAL-STAND-NODE',
      centerline: [boundary, parked],
      lengthM: 100,
      maxGroundSpeedMps: 2,
      maxWingspanM: 40,
      controlDomain: 'RAMP',
      conflictZoneIds: ['ARRIVAL_RAMP_LANE', 'ARRIVAL_STAND_A1'],
      enabled: true,
    },
  ];
  config.surface!.nodes = [...config.surface!.nodes, ...nodes];
  config.surface!.edges = [...config.surface!.edges, ...edges];
  config.conflictZones = [
    ...config.conflictZones!,
    { id: 'ARRIVAL_TAXILANE', kind: 'TAXILANE', incompatibleWith: [] },
    { id: 'ARRIVAL_RAMP_LANE', kind: 'TAXILANE', incompatibleWith: [] },
    { id: 'ARRIVAL_STAND_A1', kind: 'STAND_CLEARANCE', incompatibleWith: [] },
  ];
  config.arrivalGround = {
    stand: {
      id: 'DEMO-A1',
      parkingPosition: parked,
      headingTrueRad: 0,
      maxWingspanM: 40,
      entryNodeId: 'ARRIVAL-STAND-NODE',
      pushbackPathNodeIds: [],
      clearanceZoneId: 'ARRIVAL_STAND_A1',
    },
    holdNodeId: 'ARRIVAL-HOLD',
    rampBoundaryNodeId: 'ARRIVAL-RAMP-BOUNDARY',
    groundHandoffTicks: 30,
    rampHandoffTicks: 30,
  };
  config.scenarioId = 'SYNTHETIC-ARRIVAL-STAND-01';
  config.airportDatasetId = 'synthetic-arrival-stand-v1';
  return config;
}
