import { useRef } from 'react';
import type { ReactNode } from 'react';
import { useFrame } from '@react-three/fiber';
import { MathUtils, Vector3 } from 'three';
import type { Group } from 'three';
import type { AircraftInstance, Stand } from '../../../src/contracts.js';
import { toScene, toSceneHeading } from './coordinates.js';

/** Eases between 0 and 1 as something becomes active, for decoration only. */
function useEased(active: boolean, apply: (amount: number) => void): void {
  const amount = useRef(active ? 1 : 0);
  useFrame((_, delta) => {
    amount.current = MathUtils.damp(
      amount.current,
      active ? 1 : 0,
      3,
      Math.min(delta, 0.1),
    );
    apply(amount.current);
  });
}

function Wheels({ spots }: { spots: readonly [number, number][] }) {
  return spots.map(([x, z]) => (
    <mesh
      key={`${x}:${z}`}
      position={[x, 0.45, z]}
      rotation={[0, 0, Math.PI / 2]}
    >
      <cylinderGeometry args={[0.45, 0.45, 0.35, 12]} />
      <meshStandardMaterial color="#202326" roughness={0.9} />
    </mesh>
  ));
}

/** Cab forward along -Z. */
function Truck({
  cab,
  load,
  tank = false,
}: {
  cab: string;
  load: string;
  tank?: boolean;
}) {
  return (
    <group>
      <mesh position={[0, 1.35, -2.7]} castShadow>
        <boxGeometry args={[2.2, 1.9, 1.7]} />
        <meshStandardMaterial color={cab} roughness={0.45} />
      </mesh>
      <mesh position={[0, 1.75, -3.56]}>
        <boxGeometry args={[1.9, 0.75, 0.06]} />
        <meshStandardMaterial color="#22333f" roughness={0.15} />
      </mesh>
      <mesh position={[0, 0.65, 0.4]} castShadow>
        <boxGeometry args={[2.1, 0.35, 7.6]} />
        <meshStandardMaterial color="#3a4046" roughness={0.8} />
      </mesh>
      <mesh
        position={[0, tank ? 1.85 : 2, 1.1]}
        rotation={[tank ? Math.PI / 2 : 0, 0, 0]}
        castShadow
      >
        {tank ? (
          <cylinderGeometry args={[1.05, 1.05, 5.4, 16]} />
        ) : (
          <boxGeometry args={[2.3, 2.3, 5.2]} />
        )}
        <meshStandardMaterial color={load} roughness={0.4} />
      </mesh>
      <Wheels
        spots={[
          [-1, -2.5],
          [1, -2.5],
          [-1, 2.6],
          [1, 2.6],
        ]}
      />
    </group>
  );
}

const bagColors = ['#b5392f', '#2d65a8', '#3f7f55', '#5f4a7d'];

function BaggageTrain() {
  return (
    <group>
      <mesh position={[0, 0.85, -4]} castShadow>
        <boxGeometry args={[1.5, 1, 2.4]} />
        <meshStandardMaterial color="#f2c230" roughness={0.5} />
      </mesh>
      <Wheels
        spots={[
          [-0.7, -4.6],
          [0.7, -4.6],
          [-0.7, -3.3],
          [0.7, -3.3],
        ]}
      />
      {[-0.6, 2.6].map((z) => (
        <group key={z} position={[0, 0, z]}>
          <mesh position={[0, 0.75, 0]} castShadow>
            <boxGeometry args={[1.6, 0.2, 2.6]} />
            <meshStandardMaterial color="#59636b" />
          </mesh>
          {bagColors.map((color, index) => (
            <mesh
              key={color}
              position={[index % 2 ? 0.38 : -0.38, 1.2, index < 2 ? -0.6 : 0.6]}
              castShadow
            >
              <boxGeometry args={[0.65, 0.7, 1]} />
              <meshStandardMaterial color={color} roughness={0.8} />
            </mesh>
          ))}
          <Wheels
            spots={[
              [-0.7, 0],
              [0.7, 0],
            ]}
          />
        </group>
      ))}
    </group>
  );
}

interface Spot {
  x: number;
  z: number;
  heading: number;
}
/** Waits by the terminal and drives to the aircraft while its task is running. */
function ServiceVehicle({
  active,
  parked,
  working,
  children,
}: {
  active: boolean;
  parked: Spot;
  working: Spot;
  children: ReactNode;
}) {
  const group = useRef<Group>(null);
  useEased(active, (at) => {
    if (!group.current) return;
    group.current.position.set(
      MathUtils.lerp(parked.x, working.x, at),
      0,
      MathUtils.lerp(parked.z, working.z, at),
    );
    group.current.rotation.y = MathUtils.lerp(
      parked.heading,
      working.heading,
      at,
    );
  });
  return <group ref={group}>{children}</group>;
}

const rotunda = new Vector3(-21, 4.6, -47);
/** Cab beside the forward left door, or pulled clear of arriving aircraft. */
const docked = new Vector3(-4, 4.6, -14),
  withdrawn = new Vector3(-15, 4.6, -19);

function JetBridge({ connected }: { connected: boolean }) {
  const cab = useRef<Group>(null),
    tunnel = useRef<Group>(null);
  useEased(connected, (amount) => {
    if (!cab.current || !tunnel.current) return;
    const { position } = cab.current;
    position.lerpVectors(withdrawn, docked, amount);
    const dx = position.x - rotunda.x,
      dz = position.z - rotunda.z;
    tunnel.current.rotation.y = Math.atan2(dx, dz);
    tunnel.current.scale.z = Math.hypot(dx, dz);
  });
  return (
    <group>
      <mesh position={[rotunda.x, 3.2, rotunda.z]} castShadow>
        <cylinderGeometry args={[2.3, 2.3, 6.4, 16]} />
        <meshStandardMaterial color="#dfe3e2" roughness={0.6} />
      </mesh>
      <mesh position={[rotunda.x, 4.6, rotunda.z - 4]} castShadow>
        <boxGeometry args={[2.6, 2.8, 5]} />
        <meshStandardMaterial color="#dfe3e2" roughness={0.6} />
      </mesh>
      <group ref={tunnel} position={rotunda}>
        <mesh position={[0, 0, 0.5]} castShadow>
          <boxGeometry args={[2.5, 2.7, 1]} />
          <meshStandardMaterial color="#e9ebe8" roughness={0.55} />
        </mesh>
        <mesh position={[0, 0.25, 0.5]}>
          <boxGeometry args={[2.56, 0.9, 0.96]} />
          <meshStandardMaterial color="#3f7fa6" roughness={0.15} />
        </mesh>
      </group>
      <group ref={cab}>
        <mesh castShadow>
          <boxGeometry args={[3, 3, 3.4]} />
          <meshStandardMaterial color="#2f8f93" roughness={0.55} />
        </mesh>
        <mesh position={[-1, -2.7, -1.6]} castShadow>
          <boxGeometry args={[0.5, 2.9, 0.5]} />
          <meshStandardMaterial color="#7c878d" />
        </mesh>
        <group position={[-1, -4.6, -1.6]}>
          <Wheels
            spots={[
              [-0.6, 0],
              [0.6, 0],
            ]}
          />
        </group>
      </group>
    </group>
  );
}

/** Stand markings, jet bridge, and the vehicles for the services now in progress. */
export function StandView({
  stand,
  lineColor,
  aircraft,
}: {
  stand: Stand;
  lineColor: string;
  /** The aircraft being serviced here, if any. */
  aircraft: AircraftInstance | undefined;
}) {
  const working = (...ids: string[]) =>
    (aircraft?.turnaroundTasks ?? []).some(
      (task) => ids.includes(task.id) && task.status === 'ACTIVE',
    );
  return (
    <group
      position={toScene(stand.parkingPosition)}
      rotation={[0, toSceneHeading(stand.headingTrueRad), 0]}
    >
      {[-28, 28].map((east) => (
        <mesh key={east} position={[east, 0.08, 0]}>
          <boxGeometry args={[0.5, 0.04, 62]} />
          <meshBasicMaterial color={lineColor} />
        </mesh>
      ))}
      <mesh position={[0, 0.1, -22]}>
        <boxGeometry args={[12, 0.04, 0.6]} />
        <meshBasicMaterial color="#f0c020" />
      </mesh>
      <JetBridge
        connected={
          aircraft?.phase === 'AT_STAND' || aircraft?.phase === 'TURNAROUND'
        }
      />
      <ServiceVehicle
        active={working('fuel')}
        parked={{ x: 35, z: -44, heading: Math.PI }}
        working={{ x: 15, z: -8, heading: Math.PI }}
      >
        <Truck cab="#f4f5f2" load="#d7432f" tank />
      </ServiceVehicle>
      <ServiceVehicle
        active={working('catering')}
        parked={{ x: 29, z: -44, heading: Math.PI }}
        working={{ x: 7.5, z: -15.5, heading: Math.PI / 2 }}
      >
        <Truck cab="#2d65a8" load="#f7f8f6" />
      </ServiceVehicle>
      <ServiceVehicle
        active={working('unload-bags', 'load-bags')}
        parked={{ x: 23, z: -44, heading: Math.PI }}
        working={{ x: 8.6, z: -10, heading: Math.PI / 2 }}
      >
        <BaggageTrain />
      </ServiceVehicle>
    </group>
  );
}
