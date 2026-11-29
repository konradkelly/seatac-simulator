import type { Reservation, RunwayPhysical } from '../../../src/contracts.js';
import { toScene, toSceneHeading } from './coordinates.js';

/** Fictional rectangular runway and protection display, using the configured physical strip. */
export function RunwayView({
  strip,
  reservations,
  showProtection,
}: {
  strip: RunwayPhysical;
  reservations: readonly Reservation[];
  showProtection: boolean;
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
  const active = reservations.find(
    (item) =>
      item.resourceId === strip.protectedZoneId && item.status === 'ACTIVE',
  );
  const color =
    active?.aircraftId === 'SIM101'
      ? '#55e1d1'
      : active
        ? '#f6ba66'
        : '#90a5b8';
  return (
    <group position={center} rotation={[0, toSceneHeading(heading), 0]}>
      <mesh position={[0, 0.08, 0]} receiveShadow>
        <boxGeometry args={[strip.widthM, 0.08, length]} />
        <meshStandardMaterial color="#444e5b" roughness={0.95} />
      </mesh>
      {Array.from({ length: Math.floor(length / 18) }, (_, index) => (
        <mesh key={index} position={[0, 0.14, -length / 2 + 10 + index * 18]}>
          <boxGeometry args={[1.1, 0.03, 8]} />
          <meshBasicMaterial color="#d4d8d5" />
        </mesh>
      ))}
      {[-1, 1].flatMap((end) =>
        [-1, 1].flatMap((side) =>
          [5, 9, 13].map((offset) => (
            <mesh
              key={`${end}-${side}-${offset}`}
              position={[offset * side, 0.14, end * (length / 2 - 10)]}
            >
              <boxGeometry args={[2, 0.03, 10]} />
              <meshBasicMaterial color="#d4d8d5" />
            </mesh>
          )),
        ),
      )}
      {showProtection && (
        <mesh position={[0, 0.15, 0]}>
          <boxGeometry args={[strip.widthM, 0.03, length]} />
          <meshBasicMaterial
            color={color}
            transparent
            opacity={active ? 0.17 : 0.04}
            depthWrite={false}
          />
        </mesh>
      )}
    </group>
  );
}
