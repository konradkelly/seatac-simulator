import type { TaxiEdge, TaxiNode } from '../../../src/contracts.js';
import { createSyntheticArrivalToStandConfig } from './synthetic-arrival-stand.js';
import type { SimulationEngine } from './engine.js';

export const SYNTHETIC_TURNAROUND_DURATION_TICKS = 6000;

export function createSyntheticTurnaroundConfig() {
  const config = createSyntheticArrivalToStandConfig();
  const stand = config.arrivalGround!.stand,
    parked = stand.parkingPosition;
  const point = (eastM: number, northM: number) => ({
    eastM,
    northM,
    upM: parked.upM,
  });
  const startTurn = point(parked.eastM, parked.northM - 40);
  const center = point(parked.eastM - 60, startTurn.northM);
  const endTurn = point(center.eastM, center.northM - 60);
  const end = point(endTurn.eastM - 60, endTurn.northM);
  const nodes: TaxiNode[] = [
    { id: 'PUSHBACK-TURN', kind: 'WAYPOINT', position: startTurn },
    { id: 'PUSHBACK-STRAIGHTEN', kind: 'WAYPOINT', position: endTurn },
    { id: 'PUSHBACK-END', kind: 'PUSHBACK_END', position: end },
  ];
  stand.pushbackPathNodeIds = [
    stand.entryNodeId,
    ...nodes.map((node) => node.id),
  ];
  const arc = Array.from({ length: 13 }, (_, index) => {
    const angle = ((-index / 12) * Math.PI) / 2;
    return point(
      center.eastM + 60 * Math.cos(angle),
      center.northM + 60 * Math.sin(angle),
    );
  });
  arc[0] = startTurn;
  arc[12] = endTurn;
  const geometry = [[parked, startTurn], arc, [endTurn, end]];
  const edges: TaxiEdge[] = geometry.map((centerline, index) => ({
    id: `PUSHBACK-edge-${index}`,
    fromNodeId: stand.pushbackPathNodeIds[index]!,
    toNodeId: stand.pushbackPathNodeIds[index + 1]!,
    centerline,
    lengthM: index === 1 ? 30 * Math.PI : index === 0 ? 40 : 60,
    ...(index === 1
      ? { curve: { kind: 'CIRCULAR_ARC' as const, center, clockwise: true } }
      : {}),
    maxGroundSpeedMps: 2,
    maxWingspanM: 40,
    controlDomain: 'RAMP',
    conflictZoneIds: [
      'PUSHBACK_CORRIDOR_A1',
      'ARRIVAL_RAMP_LANE',
      'ARRIVAL_TAXILANE',
    ],
    enabled: true,
  }));
  config.surface!.nodes = [...config.surface!.nodes, ...nodes];
  config.surface!.edges = [...config.surface!.edges, ...edges];
  config.conflictZones = [
    ...config.conflictZones!,
    {
      id: 'PUSHBACK_CORRIDOR_A1',
      kind: 'PUSHBACK_CORRIDOR',
      incompatibleWith: [],
    },
  ];
  config.turnaroundPushback = {
    tasks: [
      {
        id: 'unload-passengers',
        label: 'Unload passengers',
        durationTicks: 150,
        dependsOn: [],
      },
      {
        id: 'clean-cabin',
        label: 'Clean cabin',
        durationTicks: 200,
        dependsOn: ['unload-passengers'],
      },
      {
        id: 'board-passengers',
        label: 'Board passengers',
        durationTicks: 250,
        dependsOn: ['clean-cabin', 'fuel', 'catering'],
      },
      {
        id: 'unload-bags',
        label: 'Unload bags',
        durationTicks: 100,
        dependsOn: [],
      },
      {
        id: 'load-bags',
        label: 'Load bags',
        durationTicks: 150,
        dependsOn: ['unload-bags'],
      },
      {
        id: 'fuel',
        label: 'Fuel servicing',
        durationTicks: 150,
        dependsOn: [],
      },
      { id: 'catering', label: 'Catering', durationTicks: 120, dependsOn: [] },
    ],
    pushbackEdgeIds: edges.map((edge) => edge.id),
    endHeadingTrueRad: Math.PI / 2,
    standClearanceRadiusM: 35,
    speedMps: 2,
    accelerationMps2: 0.4,
    brakingMps2: 0.5,
    rampHandoffTicks: 30,
    tugAttachTicks: 20,
    tugDisconnectTicks: 30,
  };
  config.scenarioId = 'SYNTHETIC-TURNAROUND-01';
  config.airportDatasetId = 'synthetic-turnaround-pushback-v1';
  return config;
}

/** Logical ramp operation, scheduled after parking so the arrival can reach the stand. */
export function scheduleBusyPushbackCorridor(engine: SimulationEngine): void {
  engine.scheduleResourceRequest(2500, {
    id: 'scripted-ramp-operation',
    aircraftId: 'RAMP-OP',
    resourceIds: ['PUSHBACK_CORRIDOR_A1'],
    durationTicks: 100,
    retainUntilReleased: true,
  });
  engine.scheduleResourceRelease(4500, 'scripted-ramp-operation');
}
