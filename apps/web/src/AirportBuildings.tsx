import { useLayoutEffect, useRef } from 'react';
import { Color, Object3D } from 'three';
import type { InstancedMesh } from 'three';
import type { Box, SceneryLayout } from './scenery-layout.js';

const glass = { color: '#3f7fa6', roughness: 0.12, metalness: 0.35 } as const;
const accent = '#2f8f93';

function Slab({
  box,
  color,
  elevation,
}: {
  box: Box;
  color: string;
  elevation: number;
}) {
  return (
    <mesh
      position={[box.x, elevation, box.z]}
      rotation={[-Math.PI / 2, 0, 0]}
      receiveShadow
    >
      <planeGeometry args={[box.widthM, box.depthM]} />
      <meshLambertMaterial color={color} />
    </mesh>
  );
}

const carColors = [
  '#d8dcdf',
  '#c23b36',
  '#2f6fb5',
  '#30353a',
  '#e0a52e',
  '#7d8890',
  '#f3f4f2',
  '#3d7d57',
];
const carRows = 5;

function ParkedCars({ box }: { box: Box }) {
  const ref = useRef<InstancedMesh>(null);
  const columns = Math.floor((box.widthM - 16) / 4);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const place = new Object3D();
    const color = new Color();
    for (let index = 0; index < carRows * columns; index++) {
      const scatter = (index * 7919) % 101;
      place.position.set(
        box.x - box.widthM / 2 + 10 + (index % columns) * 4,
        0.5,
        box.z - box.depthM / 2 + 11 + Math.floor(index / columns) * 14,
      );
      // Some bays stay empty, in a fixed pattern.
      place.scale.setScalar(scatter % 4 ? 1 : 0);
      place.updateMatrix();
      mesh.setMatrixAt(index, place.matrix);
      mesh.setColorAt(index, color.set(carColors[scatter % carColors.length]!));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [box, columns]);
  return (
    <instancedMesh
      ref={ref}
      key={columns}
      args={[undefined, undefined, carRows * columns]}
      frustumCulled={false}
      castShadow
    >
      <boxGeometry args={[1.9, 1.4, 4.4]} />
      <meshStandardMaterial roughness={0.35} />
    </instancedMesh>
  );
}

function Terminal({ box }: { box: Box }) {
  const front = box.depthM / 2;
  const columns = Math.floor(box.widthM / 12);
  return (
    <group position={[box.x, 0, box.z]}>
      <mesh position={[0, 7, 0]} castShadow receiveShadow>
        <boxGeometry args={[box.widthM, 14, box.depthM]} />
        <meshStandardMaterial color="#e9e4d8" roughness={0.8} />
      </mesh>
      {[-1, 1].map((side) => (
        <mesh key={side} position={[0, 8.4, side * (front + 0.15)]}>
          <boxGeometry args={[box.widthM - 4, 8.4, 0.5]} />
          <meshStandardMaterial {...glass} />
        </mesh>
      ))}
      {Array.from({ length: columns + 1 }, (_, index) => (
        <mesh
          key={index}
          position={[
            (index / columns - 0.5) * (box.widthM - 4),
            7,
            front + 0.5,
          ]}
          castShadow
        >
          <boxGeometry args={[0.6, 14, 0.8]} />
          <meshStandardMaterial color="#f5f2ea" roughness={0.7} />
        </mesh>
      ))}
      <mesh position={[0, 14.6, 1.5]} castShadow>
        <boxGeometry args={[box.widthM + 6, 1.2, box.depthM + 9]} />
        <meshStandardMaterial color={accent} roughness={0.55} />
      </mesh>
      {[-0.3, 0, 0.3].map((at) => (
        <mesh key={at} position={[at * box.widthM, 16.4, -3]} castShadow>
          <boxGeometry args={[9, 2.4, 7]} />
          <meshStandardMaterial color="#b9c0c2" roughness={0.8} />
        </mesh>
      ))}
    </group>
  );
}

function ControlTower({ box }: { box: Box }) {
  return (
    <group position={[box.x, 0, box.z]}>
      <mesh position={[0, 3, 0]} castShadow receiveShadow>
        <boxGeometry args={[box.widthM, 7, box.depthM]} />
        <meshStandardMaterial color="#d9d2c2" roughness={0.8} />
      </mesh>
      <mesh position={[0, 20, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[3.4, 4.6, 36, 16]} />
        <meshStandardMaterial color="#efeae0" roughness={0.75} />
      </mesh>
      <mesh position={[0, 39.2, 0]} castShadow>
        <cylinderGeometry args={[6.6, 4.4, 2.6, 12]} />
        <meshStandardMaterial color={accent} roughness={0.6} />
      </mesh>
      <mesh position={[0, 42.6, 0]} castShadow>
        <cylinderGeometry args={[7.4, 6.3, 4.2, 12]} />
        <meshStandardMaterial {...glass} />
      </mesh>
      <mesh position={[0, 45.2, 0]} castShadow>
        <cylinderGeometry args={[7.9, 7.9, 1, 12]} />
        <meshStandardMaterial color="#f5f2ea" roughness={0.6} />
      </mesh>
      <mesh position={[0, 49, 0]}>
        <cylinderGeometry args={[0.15, 0.25, 7, 6]} />
        <meshStandardMaterial color="#d8483c" />
      </mesh>
    </group>
  );
}

function Hangar({ box }: { box: Box }) {
  return (
    <group position={[box.x, 0, box.z]}>
      <mesh position={[0, 7, 0]} castShadow receiveShadow>
        <boxGeometry args={[box.widthM, 14, box.depthM]} />
        <meshStandardMaterial color="#c5d0d6" roughness={0.7} />
      </mesh>
      <mesh
        position={[0, 13.6, 0]}
        rotation={[Math.PI / 2, 0, 0]}
        scale={[1, 1, 0.26]}
        castShadow
      >
        <cylinderGeometry
          args={[box.widthM / 2, box.widthM / 2, box.depthM, 28]}
        />
        <meshStandardMaterial color="#b5483c" roughness={0.6} />
      </mesh>
      <mesh position={[0, 5.6, box.depthM / 2 + 0.2]}>
        <boxGeometry args={[box.widthM - 12, 11, 0.5]} />
        <meshStandardMaterial color="#7f919c" roughness={0.6} />
      </mesh>
    </group>
  );
}

/** Fictional terminal, tower, hangar, and car park around the stands. */
export function AirportBuildings({
  layout,
}: {
  layout: NonNullable<SceneryLayout['terminal']>;
}) {
  return (
    <>
      <Slab box={layout.apron} color="#a3a6a4" elevation={-0.22} />
      <Slab box={layout.carPark} color="#5b6166" elevation={-0.22} />
      <Slab box={layout.road} color="#565b60" elevation={-0.3} />
      <ParkedCars box={layout.carPark} />
      <Terminal box={layout.building} />
      <ControlTower box={layout.tower} />
      <Hangar box={layout.hangar} />
    </>
  );
}
