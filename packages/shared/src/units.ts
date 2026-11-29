/** One international nautical mile is exactly 1,852 meters. */
const METERS_PER_SECOND_PER_KNOT = 1852 / 3600;

export function knotsToMps(knots: number): number {
  return knots * METERS_PER_SECOND_PER_KNOT;
}

export function mpsToKnots(mps: number): number {
  return mps / METERS_PER_SECOND_PER_KNOT;
}
