import { createRunwayCrossingConfig } from './synthetic-runway.js';
import type { EngineConfiguration } from './engine.js';
import type { TaxiEdge } from '../../../src/contracts.js';
import { knotsToMps } from '../../shared/src/units.js';

export const SYNTHETIC_ARRIVAL_DURATION_TICKS = 1800;

export function createSyntheticArrivalConfig(): EngineConfiguration {
  const config = createRunwayCrossingConfig();
  const point = (eastM: number, northM: number, upM = 0) => ({
    eastM,
    northM,
    upM,
  });
  const strip = config.runways!.physicalRunways[0]!;
  strip.endpointA = point(0, -1500);
  strip.endpointB = point(0, 1500);
  strip.widthM = 45;
  config.runways!.directions[0]!.threshold = point(0, -1500);
  config.runways!.directions[1]!.threshold = point(0, 1500);
  config.runways!.crossings = [];
  config.conflictZones = config
    .conflictZones!.filter((item) => item.kind === 'RUNWAY_PROTECTED')
    .map((item) => ({ ...item, incompatibleWith: [] }));
  // Representative narrowbody-scale values, not a manufacturer's performance table.
  const type = config.surface!.aircraftTypes[0]!;
  Object.assign(type, {
    typeId: 'SYNTHETIC-NARROWBODY',
    lengthM: 39.5,
    wingspanM: 35.8,
    minGroundTurnRadiusM: 25,
    taxiSpeedLimitMps: knotsToMps(15),
    maxTaxiAccelerationMps2: 0.8,
    maxGroundBrakingMps2: 2,
    maxTaxiLateralAccelerationMps2: 0.8,
    modeledApproachSpeedMps: knotsToMps(140),
    modeledLiftoffSpeedMps: knotsToMps(145),
    modeledInitialClimbMps: 6,
  });
  const touchdownDistanceM = 350,
    brakingMps2 = 1.5,
    exitSpeedMps = 5,
    flareSeconds = 2,
    approachDistanceM = 3000,
    exitRadiusM = 60;
  const rolloutDistanceM =
    (type.modeledApproachSpeedMps ** 2 - exitSpeedMps ** 2) / (2 * brakingMps2);
  const exitNorthM =
    strip.endpointB.northM - touchdownDistanceM - rolloutDistanceM;
  const arc = Array.from({ length: 13 }, (_, index) => {
    const angle = ((-index / 12) * Math.PI) / 2;
    return point(
      -exitRadiusM + exitRadiusM * Math.cos(angle),
      exitNorthM + exitRadiusM * Math.sin(angle),
    );
  });
  arc[0] = point(0, exitNorthM);
  arc[12] = point(-exitRadiusM, exitNorthM - exitRadiusM);
  const stop = point(-exitRadiusM - 100, exitNorthM - exitRadiusM);
  const edges: TaxiEdge[] = [
    {
      id: 'ARRIVAL-exit-arc',
      fromNodeId: 'ARRIVAL-EXIT',
      toNodeId: 'ARRIVAL-TAXI',
      centerline: arc,
      curve: {
        kind: 'CIRCULAR_ARC',
        center: point(-exitRadiusM, exitNorthM),
        clockwise: true,
      },
      lengthM: (exitRadiusM * Math.PI) / 2,
      maxGroundSpeedMps: exitSpeedMps,
      maxWingspanM: 40,
      controlDomain: 'GROUND',
      conflictZoneIds: [],
      enabled: true,
    },
    {
      id: 'ARRIVAL-exit-stop',
      fromNodeId: 'ARRIVAL-TAXI',
      toNodeId: 'ARRIVAL-HOLD',
      centerline: [arc[12]!, stop],
      lengthM: 100,
      maxGroundSpeedMps: exitSpeedMps,
      controlDomain: 'GROUND',
      conflictZoneIds: [],
      enabled: true,
    },
  ];
  config.surface!.journeys = [];
  config.surface!.edges = edges;
  config.surface!.nodes = [
    { id: 'ARRIVAL-EXIT', kind: 'WAYPOINT', position: arc[0]! },
    { id: 'ARRIVAL-TAXI', kind: 'WAYPOINT', position: arc[12]! },
    { id: 'ARRIVAL-HOLD', kind: 'HOLD_POSITION', position: stop },
  ];
  config.arrival = {
    aircraftId: 'SIM101',
    callsign: 'SIM101',
    type,
    runwayDirectionId: 'DEMO-19',
    approachStart: point(
      0,
      strip.endpointB.northM + approachDistanceM,
      (approachDistanceM +
        touchdownDistanceM -
        (type.modeledApproachSpeedMps * flareSeconds) / 2) *
        Math.tan((3 * Math.PI) / 180),
    ),
    touchdownDistanceM,
    brakingMps2,
    exitSpeedMps,
    flareSeconds,
    goAround: { straightClimbSeconds: 20, bankAngleRad: (20 * Math.PI) / 180 },
    exitEdges: edges,
  };
  config.scenarioId = 'SYNTHETIC-ARRIVAL-01';
  config.airportDatasetId = 'synthetic-arrival-v2';
  return config;
}
