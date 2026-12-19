import type { Stand } from '../../../src/contracts.js';
import type { EngineConfiguration } from '../../../packages/simulation/src/engine.js';
import { getFlights } from '../../../packages/simulation/src/flights.js';
import {
  describeTaxiEdge,
  sampleTaxiLeg,
} from '../../../packages/simulation/src/taxi-path.js';

/** Decoration only. Positions are in scene coordinates: x east, z south. */
export interface Tree {
  x: number;
  z: number;
  heightM: number;
  conifer: boolean;
  /** 0 to 1, used to vary the foliage color. */
  tint: number;
}
export interface Box {
  x: number;
  z: number;
  widthM: number;
  depthM: number;
}
export interface SceneryLayout {
  trees: Tree[];
  /** Buildings and paving around the stands; absent without stands. */
  terminal?: {
    apron: Box;
    building: Box;
    tower: Box;
    hangar: Box;
    carPark: Box;
    road: Box;
  };
}

function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Each physical stand once, however many flights use it. */
export function uniqueStands(config: EngineConfiguration): Stand[] {
  return [
    ...new Map(
      getFlights(config).flatMap(({ arrivalGround }) =>
        arrivalGround
          ? [[arrivalGround.stand.id, arrivalGround.stand] as const]
          : [],
      ),
    ).values(),
  ];
}

/** Points along every taxi centerline, close enough together to measure clearance from. */
export function pavementPoints(
  config: EngineConfiguration,
): { x: number; z: number }[] {
  return (config.surface?.edges ?? []).flatMap((edge) => {
    const leg = describeTaxiEdge(edge);
    const count = Math.max(1, Math.ceil(leg.lengthM / 20));
    return Array.from({ length: count + 1 }, (_, index) => {
      const { position } = sampleTaxiLeg(leg, (index / count) * leg.lengthM);
      return { x: position.eastM, z: -position.northM };
    });
  });
}

/** Distance outside a runway's sideline, with room that widens along the flight paths. */
export function runwayClearanceM(
  config: EngineConfiguration,
  x: number,
  z: number,
): number {
  return Math.min(
    Infinity,
    ...(config.runways?.physicalRunways ?? []).map((strip) => {
      const { endpointA: a, endpointB: b } = strip;
      const length = Math.hypot(b.eastM - a.eastM, b.northM - a.northM);
      const east = (b.eastM - a.eastM) / length,
        north = (b.northM - a.northM) / length;
      const dx = x - a.eastM,
        dn = -z - a.northM;
      const along = dx * east + dn * north;
      const beyond = Math.max(0, -along, along - length);
      return (
        Math.abs(dx * north - dn * east) - strip.widthM / 2 - 0.12 * beyond
      );
    }),
  );
}

function isInside(box: Box, x: number, z: number, marginM: number): boolean {
  return (
    Math.abs(x - box.x) < box.widthM / 2 + marginM &&
    Math.abs(z - box.z) < box.depthM / 2 + marginM
  );
}

export function layoutScenery(config: EngineConfiguration): SceneryLayout {
  const stands = uniqueStands(config);
  const compact = !getFlights(config).length;
  const pavement = pavementPoints(config);
  let terminal: SceneryLayout['terminal'];
  // The buildings assume north-facing stands in one row, as every layout here has.
  if (stands.length) {
    const eastings = stands.map((stand) => stand.parkingPosition.eastM);
    const west = Math.min(...eastings),
      east = Math.max(...eastings);
    const z = -Math.max(...stands.map((s) => s.parkingPosition.northM));
    const x = (west + east) / 2,
      span = east - west;
    terminal = {
      apron: { x: x - 45, z: z + 24, widthM: span + 250, depthM: 152 },
      building: { x, z: z - 69, widthM: span + 130, depthM: 32 },
      tower: { x: east + 105, z: z - 95, widthM: 18, depthM: 18 },
      hangar: { x: west - 125, z: z - 84, widthM: 70, depthM: 52 },
      carPark: { x, z: z - 150, widthM: span + 130, depthM: 78 },
      road: { x, z: z - 1440, widthM: 14, depthM: 2500 },
    };
  }
  const blocked = terminal ? Object.values(terminal) : [];
  const count = Math.max(1, pavement.length);
  const centerX = pavement.reduce((sum, point) => sum + point.x, 0) / count,
    centerZ = pavement.reduce((sum, point) => sum + point.z, 0) / count;
  const random = seededRandom(19);
  const reachM = compact ? 700 : 2600;
  const fromPavementM = compact ? 48 : 85;
  const fromRunwayM = compact ? 45 : 130;
  const trees: Tree[] = [];
  // Trees grow in loose groves, so pick a grove first and scatter around it.
  for (let grove = 0; grove < (compact ? 90 : 230); grove++) {
    const angle = random() * Math.PI * 2;
    const away = reachM * Math.sqrt(random());
    const conifers = random() < 0.65;
    const size = 4 + Math.floor(random() * 16);
    const spreadM = 30 + random() * 95;
    for (let index = 0; index < size; index++) {
      const tree = {
        x: centerX + Math.cos(angle) * away + (random() - random()) * spreadM,
        z: centerZ + Math.sin(angle) * away + (random() - random()) * spreadM,
        heightM: 8 + random() * 11,
        conifer: random() < (conifers ? 0.9 : 0.15),
        tint: random(),
      };
      if (
        runwayClearanceM(config, tree.x, tree.z) > fromRunwayM &&
        blocked.every((box) => !isInside(box, tree.x, tree.z, 12)) &&
        pavement.every(
          (point) =>
            Math.hypot(point.x - tree.x, point.z - tree.z) > fromPavementM,
        )
      )
        trees.push(tree);
    }
  }
  return terminal ? { trees, terminal } : { trees };
}
