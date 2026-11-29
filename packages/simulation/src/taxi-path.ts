import type { EnuPointM, TaxiEdge } from '../../../src/contracts.js';

const TAU = 2 * Math.PI;
const EPSILON = 1e-6;
export function distance(a: EnuPointM, b: EnuPointM): number {
  return Math.hypot(b.eastM - a.eastM, b.northM - a.northM, b.upM - a.upM);
}
function positiveAngle(angle: number): number {
  return ((angle % TAU) + TAU) % TAU;
}
export function headingDifference(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}
export interface TaxiLeg {
  start: EnuPointM;
  end: EnuPointM;
  lengthM: number;
  arc?: {
    center: EnuPointM;
    radiusM: number;
    startAngle: number;
    sweep: number;
  };
}

/** Level lines or explicit circular arcs only; never silently rounds an unsafe corner. */
export function describeTaxiEdge(edge: TaxiEdge): TaxiLeg {
  if (edge.centerline.length < 2)
    throw new Error('A taxi edge needs two endpoints');
  const start = edge.centerline[0]!;
  const end = edge.centerline.at(-1)!;
  if (
    edge.centerline.some(
      (point) =>
        ![point.eastM, point.northM, point.upM].every(Number.isFinite) ||
        Math.abs(point.upM - start.upM) > EPSILON,
    )
  )
    throw new Error('Taxi paths must be finite and level');
  if (!edge.curve) {
    const lengthM = distance(start, end);
    let measured = 0;
    for (let index = 1; index < edge.centerline.length; index++)
      measured += distance(
        edge.centerline[index - 1]!,
        edge.centerline[index]!,
      );
    if (lengthM <= EPSILON || Math.abs(measured - lengthM) > EPSILON)
      throw new Error('Bends require an explicit circular arc');
    return { start, end, lengthM };
  }
  const { center, clockwise, kind } = edge.curve;
  if (
    kind !== 'CIRCULAR_ARC' ||
    typeof clockwise !== 'boolean' ||
    ![center.eastM, center.northM, center.upM].every(Number.isFinite) ||
    Math.abs(center.upM - start.upM) > EPSILON
  )
    throw new Error('Invalid circular arc definition');
  const radiusM = distance(start, center);
  if (
    radiusM <= EPSILON ||
    Math.abs(distance(end, center) - radiusM) > EPSILON ||
    distance(start, end) <= EPSILON
  )
    throw new Error('Arc endpoints must have the same positive radius');
  const angleAt = (point: EnuPointM) =>
    Math.atan2(point.northM - center.northM, point.eastM - center.eastM);
  const startAngle = angleAt(start);
  const direction = clockwise ? -1 : 1;
  const sweep =
    direction * positiveAngle(direction * (angleAt(end) - startAngle));
  if (Math.abs(sweep) > Math.PI + EPSILON)
    throw new Error('Taxi arcs must sweep at most 180 degrees');
  let previous = -EPSILON;
  for (const point of edge.centerline) {
    const delta =
      distance(point, start) <= EPSILON
        ? 0
        : positiveAngle(direction * (angleAt(point) - startAngle));
    if (
      Math.abs(distance(point, center) - radiusM) > EPSILON ||
      delta < previous - EPSILON ||
      delta > Math.abs(sweep) + EPSILON
    )
      throw new Error(
        'Arc samples must follow the declared circle and direction',
      );
    previous = delta;
  }
  return {
    start,
    end,
    lengthM: radiusM * Math.abs(sweep),
    arc: { center: structuredClone(center), radiusM, startAngle, sweep },
  };
}

export function sampleTaxiLeg(
  leg: TaxiLeg,
  distanceM: number,
): { position: EnuPointM; headingTrueRad: number } {
  if (!Number.isFinite(distanceM))
    throw new RangeError('Path distance must be finite');
  const fraction = Math.max(0, Math.min(1, distanceM / leg.lengthM));
  if (leg.arc) {
    const { center, radiusM, startAngle, sweep } = leg.arc;
    const angle = startAngle + sweep * fraction;
    const sign = Math.sign(sweep);
    return {
      position:
        fraction === 0
          ? structuredClone(leg.start)
          : fraction === 1
            ? structuredClone(leg.end)
            : {
                eastM: center.eastM + radiusM * Math.cos(angle),
                northM: center.northM + radiusM * Math.sin(angle),
                upM: center.upM,
              },
      headingTrueRad: positiveAngle(
        Math.atan2(-Math.sin(angle) * sign, Math.cos(angle) * sign),
      ),
    };
  }
  return {
    position: {
      eastM: leg.start.eastM + (leg.end.eastM - leg.start.eastM) * fraction,
      northM: leg.start.northM + (leg.end.northM - leg.start.northM) * fraction,
      upM: leg.start.upM,
    },
    headingTrueRad: positiveAngle(
      Math.atan2(
        leg.end.eastM - leg.start.eastM,
        leg.end.northM - leg.start.northM,
      ),
    ),
  };
}

export class TaxiPath {
  private readonly legs: TaxiLeg[];
  readonly lengthM: number;
  readonly minimumRadiusM: number;
  constructor(edges: readonly TaxiEdge[]) {
    if (!edges.length) throw new Error('A taxi path cannot be empty');
    this.legs = edges.map((edge) => describeTaxiEdge(structuredClone(edge)));
    for (let index = 1; index < this.legs.length; index++) {
      const previous = this.legs[index - 1]!;
      const current = this.legs[index]!;
      if (
        distance(previous.end, current.start) > EPSILON ||
        Math.abs(
          headingDifference(
            sampleTaxiLeg(previous, previous.lengthM).headingTrueRad,
            sampleTaxiLeg(current, 0).headingTrueRad,
          ),
        ) > EPSILON
      )
        throw new Error(
          'Taxi path joins must be connected and tangent-continuous',
        );
    }
    this.lengthM = this.legs.reduce((sum, leg) => sum + leg.lengthM, 0);
    this.minimumRadiusM = Math.min(
      ...this.legs.map((leg) => leg.arc?.radiusM ?? Infinity),
    );
  }
  sample(distanceM: number): ReturnType<typeof sampleTaxiLeg> & {
    edgeIndex: number;
    turnRadiusM: number | null;
  } {
    if (!Number.isFinite(distanceM))
      throw new RangeError('Path distance must be finite');
    let remaining = Math.max(0, Math.min(this.lengthM, distanceM));
    let index = 0;
    while (
      index < this.legs.length - 1 &&
      remaining >= this.legs[index]!.lengthM
    )
      remaining -= this.legs[index++]!.lengthM;
    const leg = this.legs[index]!;
    return {
      ...sampleTaxiLeg(leg, remaining),
      edgeIndex: index,
      turnRadiusM: leg.arc?.radiusM ?? null,
    };
  }
}
