import { createSyntheticSurfaceConfig } from './synthetic-surface.js';
import type { EngineConfiguration } from './engine.js';

/** A fictional perpendicular crossing of a rectangular strip, not Sea-Tac routing or separation policy. */
export function createRunwayCrossingConfig(): EngineConfiguration {
  const config = createSyntheticSurfaceConfig();
  const point = (eastM: number, northM: number) => ({ eastM, northM, upM: 0 });
  const stripId = 'DEMO-RWY',
    protectedId = 'DEMO-RWY-PROTECTED',
    crossingId = 'DEMO-CROSSING';
  config.scenarioId = 'SYNTHETIC-RUNWAY-CROSSING-01';
  config.airportDatasetId = 'synthetic-runway-crossing-v1';
  config.conflictZones = [
    {
      id: protectedId,
      kind: 'RUNWAY_PROTECTED',
      incompatibleWith: [crossingId],
    },
    {
      id: crossingId,
      kind: 'RUNWAY_CROSSING',
      incompatibleWith: [protectedId],
    },
  ];
  config.surface!.nodes = [
    {
      id: 'CROSS-HOLD',
      kind: 'HOLD_POSITION',
      position: point(-60, 0),
      relatedRunwayId: stripId,
    },
    {
      id: 'CROSS-ENTRY',
      kind: 'RUNWAY_ENTRY',
      position: point(-20, 0),
      relatedRunwayId: stripId,
    },
    {
      id: 'CROSS-EXIT',
      kind: 'WAYPOINT',
      position: point(20, 0),
      relatedRunwayId: stripId,
    },
    { id: 'CROSS-DEST', kind: 'HOLD_POSITION', position: point(60, 0) },
  ];
  config.surface!.edges = Array.from({ length: 3 }, (_, index) => ({
    id: `CROSS-edge-${index}`,
    fromNodeId: config.surface!.nodes[index]!.id,
    toNodeId: config.surface!.nodes[index + 1]!.id,
    centerline: [
      config.surface!.nodes[index]!.position,
      config.surface!.nodes[index + 1]!.position,
    ],
    lengthM: 40,
    maxGroundSpeedMps: 8,
    maxWingspanM: 30,
    controlDomain: 'GROUND' as const,
    conflictZoneIds: index === 1 ? [protectedId, crossingId] : [],
    enabled: true,
  }));
  config.surface!.journeys = [
    {
      aircraftId: 'SIM101',
      callsign: 'SIM101',
      aircraftTypeId: config.surface!.aircraftTypes[0]!.typeId,
      fromNodeId: 'CROSS-HOLD',
      toNodeId: 'CROSS-DEST',
      crossingId,
    },
  ];
  config.runways = {
    physicalRunways: [
      {
        id: stripId,
        endpointA: point(0, -100),
        endpointB: point(0, 100),
        widthM: 40,
        protectedZoneId: protectedId,
        directionIds: ['DEMO-01', 'DEMO-19'],
      },
    ],
    directions: [
      {
        id: 'DEMO-01',
        physicalRunwayId: stripId,
        threshold: point(0, -100),
        headingTrueRad: 0,
        departureEntryNodeIds: [],
        exitNodeIds: [],
      },
      {
        id: 'DEMO-19',
        physicalRunwayId: stripId,
        threshold: point(0, 100),
        headingTrueRad: Math.PI,
        departureEntryNodeIds: [],
        exitNodeIds: [],
      },
    ],
    crossings: [
      {
        id: crossingId,
        physicalRunwayId: stripId,
        holdNodeId: 'CROSS-HOLD',
        entryNodeId: 'CROSS-ENTRY',
        exitNodeId: 'CROSS-EXIT',
        edgeIds: ['CROSS-edge-1'],
        conflictZoneId: crossingId,
      },
    ],
  };
  return config;
}

/** Scripted booking models an occupied runway; no arrival/takeoff motion is claimed. */
export function scheduleRunwayCrossingDemo(
  engine: import('./engine.js').SimulationEngine,
  automaticCrossing = true,
): void {
  engine.scheduleTaxiClearance(10, 'SIM101', 2000);
  engine.scheduleRunwayReservation(1, {
    id: 'demo-runway-booking',
    aircraftId: 'RUNWAY-OP',
    runwayDirectionId: 'DEMO-01',
    durationTicks: 50,
  });
  engine.scheduleResourceRelease(200, 'demo-runway-booking');
  if (automaticCrossing)
    engine.scheduleRunwayCrossing(10, {
      id: 'demo-crossing-request',
      aircraftId: 'SIM101',
      physicalRunwayId: 'DEMO-RWY',
      entryNodeId: 'CROSS-ENTRY',
      validForTicks: 1000,
    });
}
