import type {
  AircraftType,
  ConflictZone,
  TaxiEdge,
  TaxiNode,
} from '../../../src/contracts.js';
import type { EngineConfiguration } from './engine.js';

/** Entirely fictional crossing paths; no SEA taxiways, gates, or aircraft performance claims. */
export function createSyntheticSurfaceConfig(): EngineConfiguration {
  const zones: ConflictZone[] = [
    {
      id: 'DEMO_INTERSECTION',
      kind: 'TAXI_INTERSECTION',
      incompatibleWith: [],
    },
  ];
  const nodes: TaxiNode[] = [];
  const edges: TaxiEdge[] = [];
  for (const axis of ['EAST', 'NORTH']) {
    const coordinates = [-80, -20, 20, 80];
    coordinates.forEach((coordinate, index) =>
      nodes.push({
        id: `${axis}-${index}`,
        kind: index === 3 ? 'HOLD_POSITION' : 'WAYPOINT',
        position: {
          eastM: axis === 'EAST' ? coordinate : 0,
          northM: axis === 'NORTH' ? coordinate : 0,
          upM: 0,
        },
      }),
    );
    for (let index = 0; index < 3; index++)
      edges.push({
        id: `${axis}-edge-${index}`,
        fromNodeId: `${axis}-${index}`,
        toNodeId: `${axis}-${index + 1}`,
        centerline: [
          nodes.find((node) => node.id === `${axis}-${index}`)!.position,
          nodes.find((node) => node.id === `${axis}-${index + 1}`)!.position,
        ],
        lengthM: coordinates[index + 1]! - coordinates[index]!,
        maxGroundSpeedMps: 8,
        maxWingspanM: 30,
        controlDomain: 'GROUND',
        conflictZoneIds: index === 1 ? ['DEMO_INTERSECTION'] : [],
        enabled: true,
      });
  }
  const type: AircraftType = {
    typeId: 'SYNTHETIC-TAXI-TEST',
    wingspanM: 20,
    lengthM: 24,
    minGroundTurnRadiusM: 20,
    taxiSpeedLimitMps: 8,
    maxTaxiAccelerationMps2: 1,
    maxGroundBrakingMps2: 1.5,
    modeledApproachSpeedMps: 65,
    modeledLiftoffSpeedMps: 70,
    modeledInitialClimbMps: 10,
  };
  return {
    scenarioId: 'SYNTHETIC-TAXI-01',
    airportDatasetId: 'synthetic-crossing-v1',
    seed: 20261121,
    conflictZones: zones,
    surface: {
      geometryStatus: 'SYNTHETIC',
      nodes,
      edges,
      aircraftTypes: [type],
      journeys: [
        {
          aircraftId: 'SIM101',
          callsign: 'SIM101',
          aircraftTypeId: type.typeId,
          fromNodeId: 'EAST-0',
          toNodeId: 'EAST-3',
        },
        {
          aircraftId: 'SIM202',
          callsign: 'SIM202',
          aircraftTypeId: type.typeId,
          fromNodeId: 'NORTH-0',
          toNodeId: 'NORTH-3',
        },
      ],
    },
  };
}
