import type { EngineConfiguration } from './engine.js';
import type { EnuPointM, TaxiEdge, TaxiNode } from '../../../src/contracts.js';
import type { DebugScenarioId } from '../../shared/src/simulation-protocol.js';
import { createSyntheticSurfaceConfig } from './synthetic-surface.js';
import { createRunwayCrossingConfig } from './synthetic-runway.js';
import {
  createSyntheticArrivalConfig,
  SYNTHETIC_ARRIVAL_DURATION_TICKS,
} from './synthetic-arrival.js';
import {
  createSyntheticArrivalToStandConfig,
  SYNTHETIC_STAND_DURATION_TICKS,
} from './synthetic-arrival-stand.js';
import {
  createSyntheticTurnaroundConfig,
  SYNTHETIC_TURNAROUND_DURATION_TICKS,
} from './synthetic-turnaround.js';
import {
  createSyntheticDepartureGroundConfig,
  SYNTHETIC_TAXI_OUT_DURATION_TICKS,
} from './synthetic-departure-ground.js';
import {
  createSyntheticDepartureConfig,
  SYNTHETIC_DEPARTURE_DURATION_TICKS,
} from './synthetic-departure.js';

import {
  createSyntheticTrafficConfig,
  SYNTHETIC_TRAFFIC_DURATION_TICKS,
} from './synthetic-traffic.js';

export const debugScenarioOptions: readonly {
  id: DebugScenarioId;
  title: string;
}[] = [
  { id: 'SYNTHETIC-TRAFFIC-01', title: 'Three flights / shared runway' },
  { id: 'SYNTHETIC-TAXI-01', title: 'Straight taxi crossing' },
  { id: 'SYNTHETIC-CURVED-TAXI-01', title: 'Curved taxi departures' },
  { id: 'SYNTHETIC-RUNWAY-CROSSING-01', title: 'Hold short / runway crossing' },
  { id: 'SYNTHETIC-MANUAL-CROSSING-01', title: 'Manual crossing request' },
  { id: 'SYNTHETIC-ARRIVAL-01', title: 'Arrival / landing / runway exit' },
  { id: 'SYNTHETIC-ARRIVAL-STAND-01', title: 'Arrival to stand' },
  { id: 'SYNTHETIC-TURNAROUND-01', title: 'Arrival / turnaround / pushback' },
  { id: 'SYNTHETIC-TAXI-OUT-01', title: 'Arrival to departure hold' },
  {
    id: 'SYNTHETIC-DEPARTURE-01',
    title: 'Full arrival / turnaround / departure',
  },
];
export function createCurvedSurfaceConfig(): EngineConfiguration {
  const config = createSyntheticSurfaceConfig();
  const nodes: TaxiNode[] = [];
  const edges: TaxiEdge[] = [];
  const point = (eastM: number, northM: number): EnuPointM => ({
    eastM,
    northM,
    upM: 0,
  });
  const paths = [
    {
      prefix: 'EAST',
      points: [
        point(-100, 0),
        point(-20, 0),
        point(20, 0),
        point(60, 40),
        point(60, 100),
      ],
      center: point(20, 40),
      startAngle: -Math.PI / 2,
    },
    {
      prefix: 'NORTH',
      points: [
        point(0, -100),
        point(0, -20),
        point(0, 20),
        point(-40, 60),
        point(-100, 60),
      ],
      center: point(-40, 20),
      startAngle: 0,
    },
  ];
  for (const path of paths) {
    path.points.forEach((position, index) =>
      nodes.push({
        id: `${path.prefix}-${index}`,
        position,
        kind: index === 0 || index === 4 ? 'HOLD_POSITION' : 'WAYPOINT',
      }),
    );
    for (let index = 0; index < 4; index++) {
      const arcPoints = Array.from({ length: 13 }, (_, sample) => {
        const angle = path.startAngle + ((sample / 12) * Math.PI) / 2;
        return point(
          path.center.eastM + 40 * Math.cos(angle),
          path.center.northM + 40 * Math.sin(angle),
        );
      });
      // Retain exact endpoint coordinates, avoiding fixture seam roundoff.
      arcPoints[0] = path.points[2]!;
      arcPoints[12] = path.points[3]!;
      edges.push({
        id: `${path.prefix}-edge-${index}`,
        fromNodeId: `${path.prefix}-${index}`,
        toNodeId: `${path.prefix}-${index + 1}`,
        centerline:
          index === 2
            ? arcPoints
            : [path.points[index]!, path.points[index + 1]!],
        lengthM:
          index === 2
            ? (40 * Math.PI) / 2
            : index === 0
              ? 80
              : index === 1
                ? 40
                : 60,
        ...(index === 2
          ? {
              curve: {
                kind: 'CIRCULAR_ARC' as const,
                center: path.center,
                clockwise: false,
              },
            }
          : {}),
        maxGroundSpeedMps: 8,
        maxWingspanM: 30,
        controlDomain: 'GROUND',
        conflictZoneIds: index === 1 ? ['DEMO_INTERSECTION'] : [],
        enabled: true,
      });
    }
  }
  config.scenarioId = 'SYNTHETIC-CURVED-TAXI-01';
  config.airportDatasetId = 'synthetic-curved-crossing-v1';
  config.surface!.nodes = nodes;
  config.surface!.edges = edges;
  config.surface!.aircraftTypes[0]!.maxTaxiLateralAccelerationMps2 = 0.8;
  config.surface!.journeys = config.surface!.journeys.map((journey) => ({
    ...journey,
    toNodeId: journey.toNodeId.replace('-3', '-4'),
  }));
  return config;
}

export function getDebugScenario(id: string): {
  config: EngineConfiguration;
  title: string;
  durationTicks: number;
} {
  const option = debugScenarioOptions.find((item) => item.id === id);
  if (!option) throw new Error(`Unknown debug scenario: ${id}`);
  if (id === 'SYNTHETIC-TRAFFIC-01')
    return {
      title: option.title,
      config: createSyntheticTrafficConfig(),
      durationTicks: SYNTHETIC_TRAFFIC_DURATION_TICKS,
    };
  if (id === 'SYNTHETIC-DEPARTURE-01')
    return {
      title: option.title,
      config: createSyntheticDepartureConfig(),
      durationTicks: SYNTHETIC_DEPARTURE_DURATION_TICKS,
    };
  if (id === 'SYNTHETIC-TAXI-OUT-01')
    return {
      title: option.title,
      config: createSyntheticDepartureGroundConfig(),
      durationTicks: SYNTHETIC_TAXI_OUT_DURATION_TICKS,
    };
  if (id === 'SYNTHETIC-TURNAROUND-01')
    return {
      title: option.title,
      config: createSyntheticTurnaroundConfig(),
      durationTicks: SYNTHETIC_TURNAROUND_DURATION_TICKS,
    };
  if (id === 'SYNTHETIC-ARRIVAL-STAND-01')
    return {
      title: option.title,
      config: createSyntheticArrivalToStandConfig(),
      durationTicks: SYNTHETIC_STAND_DURATION_TICKS,
    };
  if (id === 'SYNTHETIC-ARRIVAL-01')
    return {
      title: option.title,
      config: createSyntheticArrivalConfig(),
      durationTicks: SYNTHETIC_ARRIVAL_DURATION_TICKS,
    };
  if (id === 'SYNTHETIC-MANUAL-CROSSING-01') {
    const config = createRunwayCrossingConfig();
    config.scenarioId = id;
    return { title: option.title, config, durationTicks: 1200 };
  }
  return {
    title: option.title,
    config:
      id === 'SYNTHETIC-RUNWAY-CROSSING-01'
        ? createRunwayCrossingConfig()
        : id === 'SYNTHETIC-TAXI-01'
          ? createSyntheticSurfaceConfig()
          : createCurvedSurfaceConfig(),
    durationTicks: id === 'SYNTHETIC-CURVED-TAXI-01' ? 1200 : 600,
  };
}
