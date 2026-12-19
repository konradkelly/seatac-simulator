import { useEffect, useMemo } from 'react';
import { BoxGeometry, CanvasTexture } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type {
  Reservation,
  RunwayDirection,
  RunwayPhysical,
} from '../../../src/contracts.js';
import { toScene, toSceneHeading } from './coordinates.js';

/** Runways long enough for aircraft to land on get the full set of markings. */
const fullMarkingsM = 1000;

/** Painted bars as [x, z, width, length], in runway coordinates. */
function runwayMarkings(
  lengthM: number,
  widthM: number,
): [number, number, number, number][] {
  const half = lengthM / 2;
  const full = lengthM >= fullMarkingsM;
  const bars: [number, number, number, number][] = [];
  const [dash, gap, start] = full ? [30, 20, 100] : [8, 10, 10];
  for (let z = -half + start; z + dash <= half - start; z += dash + gap)
    bars.push([0, z + dash / 2, full ? 0.9 : 1.1, dash]);
  for (const end of [-1, 1])
    for (const side of [-1, 1]) {
      const near = full ? 6 : 5;
      for (let x = near / 2; x < widthM / 2 - 3; x += full ? 3.4 : 4)
        bars.push([
          x * side,
          end * (half - (full ? 21 : 10)),
          1.8,
          full ? 30 : 10,
        ]);
      if (full) {
        bars.push([side * 9, end * (half - 400), 6, 45]);
        for (const [from, count] of [
          [150, 3],
          [300, 2],
          [600, 2],
          [750, 1],
        ] as const)
          for (let bar = 0; bar < count; bar++)
            bars.push([side * (9 + bar * 3), end * (half - from), 1.8, 22.5]);
      }
    }
  if (full)
    for (const side of [-1, 1])
      bars.push([side * (widthM / 2 - 1), 0, 0.9, lengthM]);
  return bars;
}

/** White painted runway number on a transparent background. */
function numberTexture(text: string): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const context = canvas.getContext('2d');
  if (context) {
    context.fillStyle = '#f4f5f2';
    context.font = 'bold 230px Arial, sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(text, 128, 138, 250);
  }
  const texture = new CanvasTexture(canvas);
  texture.anisotropy = 8;
  return texture;
}

function RunwayNumber({
  text,
  z,
  end,
}: {
  text: string;
  z: number;
  end: 1 | -1;
}) {
  const texture = useMemo(() => numberTexture(text), [text]);
  useEffect(() => () => texture.dispose(), [texture]);
  // Reads upright to an aircraft landing over this end.
  return (
    <group position={[0, 0.16, z]} rotation={[0, end === 1 ? 0 : Math.PI, 0]}>
      <mesh rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[15, 20]} />
        <meshLambertMaterial map={texture} transparent depthWrite={false} />
      </mesh>
    </group>
  );
}

/** Fictional rectangular runway and protection display, using the configured physical strip. */
export function RunwayView({
  strip,
  directions,
  reservations,
  showProtection,
  colorFor,
}: {
  strip: RunwayPhysical;
  directions: readonly RunwayDirection[];
  reservations: readonly Reservation[];
  showProtection: boolean;
  colorFor: (aircraftId: string) => string;
}) {
  const length = Math.hypot(
    strip.endpointB.eastM - strip.endpointA.eastM,
    strip.endpointB.northM - strip.endpointA.northM,
  );
  const heading = Math.atan2(
    strip.endpointB.eastM - strip.endpointA.eastM,
    strip.endpointB.northM - strip.endpointA.northM,
  );
  const center = toScene({
    eastM: (strip.endpointA.eastM + strip.endpointB.eastM) / 2,
    northM: (strip.endpointA.northM + strip.endpointB.northM) / 2,
    upM: strip.endpointA.upM,
  });
  const markings = useMemo(
    () =>
      mergeGeometries(
        runwayMarkings(length, strip.widthM).map(([x, z, wide, long]) =>
          new BoxGeometry(wide, 0.03, long).translate(x, 0.14, z),
        ),
      ),
    [length, strip.widthM],
  );
  useEffect(() => () => markings.dispose(), [markings]);
  const numberAt = (end: 1 | -1) => {
    const point = end === 1 ? strip.endpointA : strip.endpointB;
    return directions
      .find(
        (item) =>
          Math.hypot(
            item.threshold.eastM - point.eastM,
            item.threshold.northM - point.northM,
          ) < 1,
      )
      ?.id.match(/\d+/)?.[0];
  };
  const active = reservations.find(
    (item) =>
      item.resourceId === strip.protectedZoneId && item.status === 'ACTIVE',
  );
  const color = active ? colorFor(active.aircraftId) : '#90a5b8';
  const full = length >= fullMarkingsM;
  return (
    <group position={center} rotation={[0, toSceneHeading(heading), 0]}>
      {full && (
        <mesh position={[0, -0.08, 0]} receiveShadow>
          <boxGeometry args={[strip.widthM + 15, 0.08, length + 120]} />
          <meshLambertMaterial color="#7d8283" />
        </mesh>
      )}
      <mesh position={[0, 0.08, 0]} receiveShadow>
        <boxGeometry args={[strip.widthM, 0.08, length]} />
        <meshStandardMaterial color="#4a4f54" roughness={0.95} />
      </mesh>
      {/* Rubber left by landing aircraft. */}
      {full &&
        ([-1, 1] as const).map((end) => (
          <mesh
            key={end}
            position={[0, 0.125, end * (length / 2 - 420)]}
            rotation={[-Math.PI / 2, 0, 0]}
          >
            <planeGeometry args={[13, 520]} />
            <meshBasicMaterial
              color="#16181a"
              transparent
              opacity={0.28}
              depthWrite={false}
            />
          </mesh>
        ))}
      <mesh geometry={markings} receiveShadow>
        <meshLambertMaterial color="#f4f5f2" />
      </mesh>
      {full &&
        ([1, -1] as const).map((end) => {
          const text = numberAt(end);
          return text ? (
            <RunwayNumber
              key={end}
              text={text}
              end={end}
              z={end * (length / 2 - 58)}
            />
          ) : null;
        })}
      {showProtection && (
        <mesh position={[0, 0.19, 0]}>
          <boxGeometry args={[strip.widthM, 0.03, length]} />
          <meshBasicMaterial
            color={color}
            transparent
            opacity={active ? 0.16 : 0.02}
            depthWrite={false}
          />
        </mesh>
      )}
    </group>
  );
}
