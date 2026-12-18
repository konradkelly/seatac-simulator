import { ExtrudeGeometry, Shape } from 'three';

/** Modeled at 24m long with a 20m span, nose along -Z; the caller scales it to the type. */
const bodyColor = '#e4ecf1';

function plate(points: readonly [number, number][], thickness: number) {
  const shape = new Shape();
  points.forEach(([x, y], index) =>
    index ? shape.lineTo(x, y) : shape.moveTo(x, y),
  );
  return new ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false });
}
/** Swept half-surface in the ground plane, mirrored for the other side. */
function swept(side: 1 | -1, points: readonly [number, number][]) {
  const ordered = side === 1 ? points : [...points].reverse();
  return plate(
    ordered.map(([x, z]): [number, number] => [x * side, z]),
    0.25,
  ).rotateX(Math.PI / 2);
}
const wing: [number, number][] = [
  [0.8, -3],
  [10, 3.4],
  [10, 4.9],
  [0.8, 2.8],
];
const stabilizer: [number, number][] = [
  [0.4, 8.2],
  [3.8, 10.6],
  [3.8, 11.7],
  [0.4, 11],
];
// Shared for the life of the page: every aircraft draws the same shapes.
const wings = [swept(1, wing), swept(-1, wing)];
const stabilizers = [swept(1, stabilizer), swept(-1, stabilizer)];
const fin = plate(
  [
    [7, 0],
    [10.6, 4.4],
    [12, 4.4],
    [11.3, 0],
  ],
  0.3,
).rotateY(-Math.PI / 2);

export function AircraftModel({ color, tug }: { color: string; tug: boolean }) {
  return (
    <group>
      <mesh position={[0, 2.5, -1]} rotation={[Math.PI / 2, 0, 0]} castShadow>
        <cylinderGeometry args={[1.25, 1.25, 17, 16]} />
        <meshStandardMaterial color={bodyColor} roughness={0.45} />
      </mesh>
      <mesh position={[0, 2.5, -9.5]} scale={[1, 1, 2]} castShadow>
        <sphereGeometry args={[1.25, 16, 12]} />
        <meshStandardMaterial color={bodyColor} roughness={0.45} />
      </mesh>
      <mesh position={[0, 2.7, 9.6]} rotation={[Math.PI / 2, 0, 0]} castShadow>
        <coneGeometry args={[1.25, 4.8, 16]} />
        <meshStandardMaterial color={bodyColor} roughness={0.45} />
      </mesh>
      {wings.map((geometry, index) => (
        <mesh
          key={index}
          geometry={geometry}
          position={[0, 2.1, 0]}
          castShadow
          dispose={null}
        >
          <meshStandardMaterial color={color} roughness={0.5} />
        </mesh>
      ))}
      {stabilizers.map((geometry, index) => (
        <mesh
          key={index}
          geometry={geometry}
          position={[0, 3, 0]}
          castShadow
          dispose={null}
        >
          <meshStandardMaterial color={color} roughness={0.5} />
        </mesh>
      ))}
      <mesh geometry={fin} position={[0.15, 3, 0]} castShadow dispose={null}>
        <meshStandardMaterial color={color} roughness={0.5} />
      </mesh>
      {[-3.5, 3.5].map((x) => (
        <mesh
          key={x}
          position={[x, 1.35, -1.6]}
          rotation={[Math.PI / 2, 0, 0]}
          castShadow
        >
          <cylinderGeometry args={[0.65, 0.55, 2.6, 12]} />
          <meshStandardMaterial color="#8c9aa5" roughness={0.5} />
        </mesh>
      ))}
      {tug && (
        <group>
          <mesh position={[0, 0.65, -15.5]} castShadow>
            <boxGeometry args={[2.8, 1.3, 3.4]} />
            <meshStandardMaterial color="#f6ba66" roughness={0.65} />
          </mesh>
          <mesh position={[0, 0.4, -12.9]}>
            <boxGeometry args={[0.3, 0.25, 2]} />
            <meshStandardMaterial color="#c8d5dd" />
          </mesh>
        </group>
      )}
    </group>
  );
}
