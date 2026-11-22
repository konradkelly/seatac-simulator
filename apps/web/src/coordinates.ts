import type { EnuPointM } from '../../../src/contracts.js';

/** Right-handed Three frame: east +X, up +Y, north -Z. Aircraft nose is local -Z. */
export function toScene(point: EnuPointM): [number, number, number] {
  return [point.eastM, point.upM, -point.northM];
}
export function toSceneHeading(headingTrueRad: number): number {
  return -headingTrueRad;
}
