import { useEffect, useMemo } from 'react';
import { BufferGeometry, Float32BufferAttribute } from 'three';
import type { TaxiEdge } from '../../../src/contracts.js';
import {
  describeTaxiEdge,
  sampleTaxiLeg,
} from '../../../packages/simulation/src/taxi-path.js';

/** Render only: uses the same analytic centerline as engine guidance. */
export function TaxiStrip({
  edge,
  widthM,
  offsetM = 0,
  elevation,
  color,
  pavement = false,
  extendStart = 0,
  extendEnd = 0,
  opacity = 1,
}: {
  edge: TaxiEdge;
  widthM: number;
  offsetM?: number;
  elevation: number;
  color: string;
  pavement?: boolean;
  extendStart?: number;
  extendEnd?: number;
  opacity?: number;
}) {
  const geometry = useMemo(() => {
    const leg = describeTaxiEdge(edge);
    const steps = Math.max(
      1,
      Math.ceil((leg.lengthM + extendStart + extendEnd) / 3),
    );
    const vertices: number[] = [];
    const pointAt = (index: number, side: number): number[] => {
      const along =
        -extendStart +
        (index / steps) * (leg.lengthM + extendStart + extendEnd);
      const pose = sampleTaxiLeg(leg, along);
      const extra =
        along < 0 ? along : along > leg.lengthM ? along - leg.lengthM : 0;
      const lateral = offsetM + (side * widthM) / 2;
      return [
        pose.position.eastM +
          Math.sin(pose.headingTrueRad) * extra +
          Math.cos(pose.headingTrueRad) * lateral,
        pose.position.upM + elevation,
        -pose.position.northM -
          Math.cos(pose.headingTrueRad) * extra +
          Math.sin(pose.headingTrueRad) * lateral,
      ];
    };
    for (let index = 0; index < steps; index++) {
      const left = pointAt(index, -1),
        right = pointAt(index, 1);
      const nextLeft = pointAt(index + 1, -1),
        nextRight = pointAt(index + 1, 1);
      vertices.push(
        ...left,
        ...right,
        ...nextLeft,
        ...right,
        ...nextRight,
        ...nextLeft,
      );
    }
    const result = new BufferGeometry();
    result.setAttribute('position', new Float32BufferAttribute(vertices, 3));
    result.computeVertexNormals();
    return result;
  }, [edge, widthM, offsetM, elevation, extendStart, extendEnd]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <mesh geometry={geometry} receiveShadow={pavement}>
      {pavement ? (
        <meshStandardMaterial color={color} roughness={0.95} />
      ) : (
        <meshBasicMaterial
          color={color}
          transparent={opacity < 1}
          opacity={opacity}
          depthWrite={opacity === 1}
        />
      )}
    </mesh>
  );
}
