import { Vector3 } from 'three';
import type { EnuPointM } from '../../../src/contracts.js';
import {
  goAroundRadiusM,
  type ArrivalConfiguration,
} from '../../../packages/simulation/src/arrival.js';
import type { EngineConfiguration } from '../../../packages/simulation/src/engine.js';
import { getFlights } from '../../../packages/simulation/src/flights.js';
import { toScene } from './coordinates.js';

export type CameraMode = 'overview' | 'airport' | 'top' | 'follow';

/** What each camera preset must keep in view, in scene coordinates. */
export interface SceneExtent {
  everything: Vector3[];
  airport: Vector3[];
  /** Small surface-only layouts need no approach path or distant horizon. */
  compact: boolean;
  radiusM: number;
  center: Vector3;
}

/** Corners around the right-hand holding racetrack, at the approach fix altitude. */
export function holdingOutline(
  arrival: ArrivalConfiguration,
  headingTrueRad: number,
): EnuPointM[] {
  const radius = goAroundRadiusM(arrival);
  const leg =
    (arrival.sequencing?.holdingLegSeconds ?? 0) *
    arrival.type.modeledApproachSpeedMps;
  const at = (ahead: number, right: number): EnuPointM => ({
    eastM:
      arrival.approachStart.eastM +
      ahead * Math.sin(headingTrueRad) +
      right * Math.cos(headingTrueRad),
    northM:
      arrival.approachStart.northM +
      ahead * Math.cos(headingTrueRad) -
      right * Math.sin(headingTrueRad),
    upM: arrival.approachStart.upM,
  });
  const turn = (startAngle: number, centerAhead: number) =>
    Array.from({ length: 25 }, (_, index) => {
      const angle = startAngle + (index / 24) * Math.PI;
      return at(
        centerAhead + radius * Math.sin(angle),
        radius * (1 - Math.cos(angle)),
      );
    });
  return [...turn(0, 0), ...turn(Math.PI, -leg)];
}

export function sceneExtent(config: EngineConfiguration): SceneExtent {
  const scene = (point: EnuPointM) => new Vector3(...toScene(point));
  const flights = getFlights(config);
  const airport = [
    ...(config.surface?.nodes ?? []).map((node) => scene(node.position)),
    // Stands extend past their parking node to the terminal behind them.
    ...flights.flatMap(({ arrivalGround }) =>
      arrivalGround
        ? [-50, 50].map((east) =>
            scene({
              ...arrivalGround.stand.parkingPosition,
              eastM: arrivalGround.stand.parkingPosition.eastM + east,
              northM: arrivalGround.stand.parkingPosition.northM + 80,
            }),
          )
        : [],
    ),
  ];
  const everything = [
    ...airport,
    ...(config.runways?.physicalRunways ?? []).flatMap((strip) => [
      scene(strip.endpointA),
      scene(strip.endpointB),
    ]),
    ...flights.flatMap(({ arrival }) => {
      const heading =
        config.runways?.directions.find(
          (item) => item.id === arrival.runwayDirectionId,
        )?.headingTrueRad ?? 0;
      return [
        scene(arrival.approachStart),
        ...(arrival.sequencing
          ? holdingOutline(arrival, heading).map(scene)
          : []),
      ];
    }),
  ];
  const center = middle(everything).setY(0);
  return {
    airport,
    everything,
    compact: !flights.length,
    center,
    radiusM: Math.max(
      150,
      ...everything.map((point) => point.distanceTo(center)),
    ),
  };
}

function middle(points: readonly Vector3[]): Vector3 {
  const min = points[0]!.clone(),
    max = points[0]!.clone();
  for (const point of points) {
    min.min(point);
    max.max(point);
  }
  return min.add(max).multiplyScalar(0.5);
}

/** Closest camera along `direction` that keeps every point inside the usable screen area. */
export function fitCamera(
  points: readonly Vector3[],
  direction: Vector3,
  verticalFovRad: number,
  aspect: number,
  usable: { width: number; height: number },
): { position: Vector3; target: Vector3 } {
  const target = middle(points);
  const back = direction.clone().normalize();
  const right = new Vector3(0, 1, 0).cross(back).normalize();
  const up = back.clone().cross(right);
  const tanV = Math.tan(verticalFovRad / 2);
  const halfWidth = tanV * aspect * usable.width,
    halfHeight = tanV * usable.height;
  let away = 60;
  for (const point of points) {
    const offset = point.clone().sub(target);
    away = Math.max(
      away,
      offset.dot(back) +
        Math.max(
          Math.abs(offset.dot(right)) / halfWidth,
          Math.abs(offset.dot(up)) / halfHeight,
        ),
    );
  }
  return { target, position: target.clone().addScaledVector(back, away) };
}
