import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import {
  BoxGeometry,
  CylinderGeometry,
  ExtrudeGeometry,
  MathUtils,
  Matrix4,
  Shape,
  SphereGeometry,
  Vector3,
} from 'three';
import type { Group } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Modeled at 24m long with a 20m span, nose along -Z, wheels resting on y = 0.
 * The caller scales it to the type.
 */
const bodyColor = '#f7f9fa',
  wingColor = '#c9d1d6',
  metalColor = '#8c9aa5',
  tireColor = '#1d2023';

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
  [3.4, 2.5],
  [0.8, 2.6],
];
const stabilizer: [number, number][] = [
  [0.4, 8.2],
  [3.8, 10.6],
  [3.8, 11.7],
  [0.4, 11],
];
// Shared for the life of the page: every aircraft draws the same shapes.
const wings = mergeGeometries([swept(1, wing), swept(-1, wing)]);
const stabilizers = mergeGeometries([
  swept(1, stabilizer),
  swept(-1, stabilizer),
]);
const fin = plate(
  [
    [6.6, 0],
    [10.6, 4.6],
    [12.1, 4.6],
    [11.3, 0],
  ],
  0.3,
).rotateY(-Math.PI / 2);
const winglets = mergeGeometries(
  [-1, 1].map((side) =>
    plate(
      [
        [3.5, 0],
        [4.6, 1.5],
        [5.2, 1.5],
        [4.9, 0],
      ],
      0.12,
    )
      .rotateY(-Math.PI / 2)
      .translate(side * 9.95 + 0.06, 0, 0),
  ),
);
const windows = mergeGeometries(
  Array.from({ length: 25 }, (_, index) =>
    [-1, 1].map((side) =>
      new BoxGeometry(0.06, 0.3, 0.2).translate(
        side * 1.222,
        2.8,
        -8.4 + index * 0.6,
      ),
    ),
  ).flat(),
);
const doors = mergeGeometries(
  [-8.95, 6.95].flatMap((z) =>
    [-1, 1].map((side) =>
      new BoxGeometry(0.05, 1.05, 0.5).translate(side * 1.225, 2.55, z),
    ),
  ),
);
/** Livery band just below the windows. */
const stripe = mergeGeometries(
  [-1, 1].map((side) =>
    new BoxGeometry(0.05, 0.28, 16.9).translate(side * 1.215, 2.22, -1),
  ),
);
/** Front section of a slightly larger nose, so it sits on the surface. */
const cockpit = new SphereGeometry(
  1.262,
  14,
  4,
  Math.PI * 1.5 - 0.95,
  1.9,
  0.98,
  0.3,
);

/** Tapers upward from the fuselage, leaving room for the tail to rotate at liftoff. */
const tailCone = new CylinderGeometry(0.22, 1.25, 4.9, 28, 1)
  .rotateX(Math.PI / 2)
  .applyMatrix4(new Matrix4().makeShear(0, 0, 0, 0, 0, 0.16))
  .translate(0, 2.5 + 0.16 * 2.45, 9.95);

/** A pair of wheels on one axle. The hub bar makes their rotation visible. */
function wheelPair(radius: number, width: number, apart: number) {
  const each = (make: (x: number, side: number) => CylinderGeometry) =>
    [-1, 1].map((side) => make((side * apart) / 2, side));
  return {
    tires: mergeGeometries(
      each((x) =>
        new CylinderGeometry(radius, radius, width, 20)
          .rotateZ(Math.PI / 2)
          .translate(x, 0, 0),
      ),
    ),
    hubs: mergeGeometries([
      ...each((x) =>
        new CylinderGeometry(radius * 0.52, radius * 0.52, width + 0.03, 6)
          .rotateZ(Math.PI / 2)
          .translate(x, 0, 0),
      ),
      new CylinderGeometry(0.05, 0.05, apart, 8).rotateZ(Math.PI / 2),
    ]),
  };
}
const mainWheels = wheelPair(0.38, 0.26, 0.56),
  noseWheels = wheelPair(0.28, 0.18, 0.38);

interface LegProps {
  x: number;
  z: number;
  top: number;
  radius: number;
  wheels: typeof mainWheels;
}
const legs: readonly (LegProps & { fold: 'in' | 'forward' })[] = [
  {
    x: 0,
    z: -8.1,
    top: 1.75,
    radius: 0.28,
    wheels: noseWheels,
    fold: 'forward',
  },
  {
    x: -1.75,
    z: 1.15,
    top: 2.05,
    radius: 0.38,
    wheels: mainWheels,
    fold: 'in',
  },
  { x: 1.75, z: 1.15, top: 2.05, radius: 0.38, wheels: mainWheels, fold: 'in' },
];

function LandingGear({
  down,
  root,
}: {
  down: boolean;
  root: React.RefObject<Group | null>;
}) {
  const gear = useRef<Group>(null);
  const extended = useRef(down ? 1 : 0);
  const last = useRef<Vector3 | null>(null);
  const now = useRef(new Vector3()),
    forward = useRef(new Vector3());
  useFrame((_, delta) => {
    if (!gear.current || !root.current) return;
    const toward = down ? 1 : 0;
    extended.current = MathUtils.clamp(
      extended.current + Math.sign(toward - extended.current) * delta * 0.6,
      Math.min(toward, extended.current),
      Math.max(toward, extended.current),
    );
    gear.current.visible = extended.current > 0.02;

    // Roll by the distance actually drawn, backward during pushback.
    root.current.getWorldPosition(now.current);
    root.current.getWorldDirection(forward.current).negate();
    let rolledM = 0;
    if (last.current) {
      if (now.current.y < 0.5)
        rolledM = forward.current.dot(last.current.sub(now.current).negate());
      last.current.copy(now.current);
    } else last.current = now.current.clone();
    const scale = root.current.getWorldScale(forward.current).y;
    legs.forEach((leg, index) => {
      const pivot = gear.current!.children[index]!;
      const fold = (1 - extended.current) * (Math.PI / 2);
      if (leg.fold === 'forward') pivot.rotation.x = fold;
      else pivot.rotation.z = -Math.sign(leg.x) * fold;
      const axle = pivot.children[0]!;
      axle.rotation.x -= (rolledM / (leg.radius * scale)) % (Math.PI * 2);
    });
  });
  return (
    <group ref={gear}>
      {legs.map(({ x, z, top, radius, wheels }) => (
        <group key={`${x}:${z}`} position={[x, top, z]}>
          <group position={[0, radius - top, 0]}>
            <mesh geometry={wheels.tires} castShadow dispose={null}>
              <meshStandardMaterial color={tireColor} roughness={0.9} />
            </mesh>
            <mesh geometry={wheels.hubs} dispose={null}>
              <meshStandardMaterial
                color="#d5dbdf"
                roughness={0.35}
                metalness={0.3}
                flatShading
              />
            </mesh>
          </group>
          <mesh position={[0, (radius - top) / 2, 0]} castShadow>
            <cylinderGeometry args={[0.1, 0.075, top - radius, 10]} />
            <meshStandardMaterial color="#b9c2c8" roughness={0.4} />
          </mesh>
          <mesh
            position={[0, (radius - top) * 0.45, 0.28]}
            rotation={[0.42, 0, 0]}
          >
            <cylinderGeometry args={[0.045, 0.045, (top - radius) * 0.9, 8]} />
            <meshStandardMaterial color={metalColor} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

export function AircraftModel({
  color,
  tug,
  gearDown,
}: {
  color: string;
  tug: boolean;
  gearDown: boolean;
}) {
  const root = useRef<Group>(null);
  return (
    <group ref={root}>
      <mesh position={[0, 2.5, -1]} rotation={[Math.PI / 2, 0, 0]} castShadow>
        <cylinderGeometry args={[1.25, 1.25, 17, 28]} />
        <meshStandardMaterial color={bodyColor} roughness={0.35} />
      </mesh>
      <mesh position={[0, 2.5, -9.5]} scale={[1, 1, 2]} castShadow>
        <sphereGeometry args={[1.25, 28, 18]} />
        <meshStandardMaterial color={bodyColor} roughness={0.35} />
      </mesh>
      <mesh
        geometry={cockpit}
        position={[0, 2.5, -9.5]}
        scale={[1, 1, 2]}
        dispose={null}
      >
        <meshStandardMaterial color="#16222c" roughness={0.12} />
      </mesh>
      <mesh geometry={tailCone} castShadow dispose={null}>
        <meshStandardMaterial color={bodyColor} roughness={0.35} />
      </mesh>
      {/* Wing fairing, which also houses the retracted main gear. */}
      <mesh position={[0, 1.75, 0.2]} scale={[1.45, 0.7, 4]} castShadow>
        <sphereGeometry args={[1, 18, 12]} />
        <meshStandardMaterial color={wingColor} roughness={0.5} />
      </mesh>
      <mesh geometry={windows} dispose={null}>
        <meshStandardMaterial color="#27455c" roughness={0.15} />
      </mesh>
      <mesh geometry={doors} dispose={null}>
        <meshStandardMaterial color="#d3dade" roughness={0.5} />
      </mesh>
      <mesh geometry={stripe} dispose={null}>
        <meshStandardMaterial color={color} roughness={0.45} />
      </mesh>
      <mesh
        geometry={wings}
        position={[0, 2.1, 0]}
        castShadow
        receiveShadow
        dispose={null}
      >
        <meshStandardMaterial color={wingColor} roughness={0.45} />
      </mesh>
      <mesh geometry={winglets} position={[0, 2, 0]} castShadow dispose={null}>
        <meshStandardMaterial color={color} roughness={0.45} />
      </mesh>
      <mesh
        geometry={stabilizers}
        position={[0, 3, 0]}
        castShadow
        dispose={null}
      >
        <meshStandardMaterial color={wingColor} roughness={0.45} />
      </mesh>
      <mesh geometry={fin} position={[0.15, 3.1, 0]} castShadow dispose={null}>
        <meshStandardMaterial color={color} roughness={0.45} />
      </mesh>
      {[-3.5, 3.5].map((x) => (
        <group key={x} position={[x, 1.38, -1.7]}>
          <mesh rotation={[Math.PI / 2, 0, 0]} castShadow>
            <cylinderGeometry args={[0.5, 0.7, 2.9, 20]} />
            <meshStandardMaterial color={color} roughness={0.4} />
          </mesh>
          <mesh position={[0, 0, -1.42]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.72, 0.72, 0.22, 20]} />
            <meshStandardMaterial
              color="#dfe5e8"
              roughness={0.25}
              metalness={0.4}
            />
          </mesh>
          <mesh position={[0, 0, -1.54]} rotation={[0, Math.PI, 0]}>
            <circleGeometry args={[0.6, 20]} />
            <meshStandardMaterial color="#20262b" roughness={0.6} />
          </mesh>
          <mesh position={[0, 0.62, 0.5]}>
            <boxGeometry args={[0.16, 0.5, 2.6]} />
            <meshStandardMaterial color={wingColor} />
          </mesh>
        </group>
      ))}
      {/* Position lights: red on the left, green on the right, white at the tail. */}
      {(
        [
          [-9.95, 2.05, 3.5, '#ff3b30'],
          [9.95, 2.05, 3.5, '#2fd36b'],
          [0, 3.28, 12.4, '#ffffff'],
        ] as const
      ).map(([x, y, z, light]) => (
        <mesh key={light} position={[x, y, z]}>
          <sphereGeometry args={[0.12, 8, 6]} />
          <meshBasicMaterial color={light} />
        </mesh>
      ))}
      <LandingGear down={gearDown} root={root} />
      {tug && (
        <group position={[0, 0, -12.9]}>
          <mesh position={[0, 0.62, 0]} castShadow>
            <boxGeometry args={[1.9, 0.65, 3.6]} />
            <meshStandardMaterial color="#f2b632" roughness={0.55} />
          </mesh>
          <mesh position={[0, 1.2, -0.9]} castShadow>
            <boxGeometry args={[1.5, 0.75, 1.1]} />
            <meshStandardMaterial color="#22333f" roughness={0.2} />
          </mesh>
          <mesh position={[0, 0.35, 3.1]}>
            <boxGeometry args={[0.16, 0.14, 3]} />
            <meshStandardMaterial color="#e04b3a" />
          </mesh>
          {[-0.95, 0.95].flatMap((x) =>
            [-1.15, 1.15].map((z) => (
              <mesh
                key={`${x}:${z}`}
                position={[x, 0.36, z]}
                rotation={[0, 0, Math.PI / 2]}
              >
                <cylinderGeometry args={[0.36, 0.36, 0.3, 14]} />
                <meshStandardMaterial color={tireColor} roughness={0.9} />
              </mesh>
            )),
          )}
        </group>
      )}
    </group>
  );
}
