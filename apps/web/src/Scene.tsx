import { Component, useEffect, useRef } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Vector3 } from 'three';
import type { Group } from 'three';
import type {
  AircraftInstance,
  TaxiEdge,
  WorldState,
} from '../../../src/contracts.js';
import { createSyntheticSurfaceConfig } from '../../../packages/simulation/src/synthetic-surface.js';
import { toScene, toSceneHeading } from './coordinates.js';

const scenario = createSyntheticSurfaceConfig().surface!;
export type CameraMode = 'perspective' | 'top' | 'follow';
interface SceneProps {
  state: WorldState;
  selected: string;
  select: (id: string) => void;
  cameraMode: CameraMode;
  showRoutes: boolean;
  showReservations: boolean;
  showNodes: boolean;
}

class SceneBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(_error: Error, _info: ErrorInfo) {
    /* Inspector and controls remain usable. */
  }
  render() {
    return this.state.failed ? (
      <div className="scene-fallback">
        The 3D view could not start. Try a browser with WebGL enabled. Aircraft
        data and controls are available alongside this view.
      </div>
    ) : (
      this.props.children
    );
  }
}

function Camera({
  mode,
  aircraft,
}: {
  mode: CameraMode;
  aircraft: AircraftInstance | undefined;
}) {
  const { camera, gl } = useThree();
  const controls = useRef<OrbitControls | null>(null);
  useEffect(() => {
    const orbit = new OrbitControls(camera, gl.domElement);
    orbit.enableDamping = true;
    orbit.minDistance = 60;
    orbit.maxDistance = 500;
    orbit.maxPolarAngle = Math.PI / 2 - 0.05;
    controls.current = orbit;
    return () => {
      controls.current = null;
      orbit.dispose();
    };
  }, [camera, gl]);
  useEffect(() => {
    camera.up.set(0, 1, 0);
    if (mode === 'top') camera.position.set(0, 280, 0.01);
    else camera.position.set(145, 180, 175);
    controls.current?.target.set(0, 0, 0);
    camera.lookAt(0, 0, 0);
    controls.current?.update();
  }, [mode, camera]);
  useFrame((_, delta) => {
    const orbit = controls.current;
    if (!orbit) return;
    orbit.enabled = mode !== 'follow';
    if (mode === 'follow' && aircraft) {
      const target = new Vector3(...toScene(aircraft.pose.position));
      const desired = target.clone().add(new Vector3(90, 120, 110));
      const smoothing = 1 - Math.exp(-Math.min(delta, 0.1) * 6);
      camera.position.lerp(desired, smoothing);
      orbit.target.lerp(target, smoothing);
    }
    orbit.update();
  });
  return null;
}

function Aircraft({
  aircraft,
  selected,
  select,
}: {
  aircraft: AircraftInstance;
  selected: boolean;
  select: () => void;
}) {
  const group = useRef<Group>(null);
  // Poses are worker snapshots. No visual extrapolation into an unauthorized segment.
  const position = toScene(aircraft.pose.position);
  const color = aircraft.id === 'SIM101' ? '#55e1d1' : '#f6ba66';
  return (
    <group
      ref={group}
      position={position}
      rotation={[0, toSceneHeading(aircraft.pose.headingTrueRad), 0]}
      onClick={(event) => {
        event.stopPropagation();
        select();
      }}
    >
      <mesh position={[0, 2.2, 0]} rotation={[Math.PI / 2, 0, 0]} castShadow>
        <cylinderGeometry args={[1.4, 1.4, 19, 12]} />
        <meshStandardMaterial color={color} roughness={0.5} />
      </mesh>
      <mesh
        position={[0, 2.2, -10.5]}
        rotation={[-Math.PI / 2, 0, 0]}
        castShadow
      >
        <coneGeometry args={[1.4, 3, 12]} />
        <meshStandardMaterial color={color} />
      </mesh>
      <mesh position={[0, 2.4, 0.8]} castShadow>
        <boxGeometry args={[20, 0.45, 3.7]} />
        <meshStandardMaterial color={color} />
      </mesh>
      <mesh position={[0, 2.8, 8]} castShadow>
        <boxGeometry args={[7.5, 0.35, 2.5]} />
        <meshStandardMaterial color={color} />
      </mesh>
      <mesh position={[0, 4, 8]} castShadow>
        <boxGeometry args={[0.4, 4, 3]} />
        <meshStandardMaterial color={color} />
      </mesh>
      {selected && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.25, 0]}>
          <ringGeometry args={[15, 15.6, 64]} />
          <meshBasicMaterial color={color} transparent opacity={0.7} />
        </mesh>
      )}
    </group>
  );
}

function RouteSegment({ edge, color }: { edge: TaxiEdge; color: string }) {
  const a = edge.centerline[0]!;
  const b = edge.centerline.at(-1)!;
  const alongEast = Math.abs(a.eastM - b.eastM) > 0;
  return (
    <mesh
      position={[(a.eastM + b.eastM) / 2, 0.16, -(a.northM + b.northM) / 2]}
    >
      <boxGeometry
        args={
          alongEast
            ? [edge.lengthM - 1, 0.1, 0.45]
            : [0.45, 0.1, edge.lengthM - 1]
        }
      />
      <meshBasicMaterial color={color} transparent opacity={0.85} />
    </mesh>
  );
}

export default function Scene(props: SceneProps) {
  const active = Object.values(props.state.reservations).find(
    (reservation) => reservation.status === 'ACTIVE',
  );
  const zoneColor = active
    ? active.aircraftId === 'SIM101'
      ? '#55e1d1'
      : '#f6ba66'
    : '#90a5b8';
  return (
    <SceneBoundary>
      <Canvas
        shadows
        camera={{ position: [145, 180, 175], fov: 47, near: 1, far: 1000 }}
        dpr={[1, 1.75]}
        fallback={
          <div className="scene-fallback">
            WebGL is unavailable. You can still inspect and control aircraft in
            the side panel.
          </div>
        }
      >
        <color attach="background" args={['#101d28']} />
        <ambientLight intensity={1.1} />
        <directionalLight
          position={[90, 140, 40]}
          intensity={2.2}
          castShadow
          shadow-mapSize={[1024, 1024]}
          shadow-camera-left={-130}
          shadow-camera-right={130}
          shadow-camera-top={130}
          shadow-camera-bottom={-130}
          shadow-camera-far={350}
          shadow-bias={-0.001}
        />
        <Camera
          mode={props.cameraMode}
          aircraft={props.state.aircraft[props.selected]}
        />
        <mesh
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, -0.12, 0]}
          receiveShadow
        >
          <planeGeometry args={[280, 280]} />
          <meshStandardMaterial color="#172a33" roughness={1} />
        </mesh>
        <gridHelper
          args={[260, 26, '#29414c', '#203640']}
          position={[0, -0.04, 0]}
        />
        {[false, true].map((vertical) => (
          <mesh key={String(vertical)} position={[0, 0.01, 0]} receiveShadow>
            <boxGeometry args={vertical ? [32, 0.1, 180] : [180, 0.1, 32]} />
            <meshStandardMaterial color="#303e47" roughness={0.95} />
          </mesh>
        ))}
        {[-1, 1].flatMap((side) =>
          [false, true].map((vertical) => (
            <mesh
              key={`${side}-${vertical}`}
              position={vertical ? [side * 15, 0.1, 0] : [0, 0.1, side * 15]}
            >
              <boxGeometry
                args={vertical ? [0.25, 0.05, 180] : [180, 0.05, 0.25]}
              />
              <meshBasicMaterial color="#63716c" />
            </mesh>
          )),
        )}
        {props.showReservations && (
          <group>
            <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.12, 0]}>
              <planeGeometry args={[40, 40]} />
              <meshBasicMaterial
                color={zoneColor}
                transparent
                opacity={active ? 0.19 : 0.06}
                depthWrite={false}
              />
            </mesh>
            <mesh position={[0, 0.2, 0]}>
              <boxGeometry args={[40, 0.1, 40]} />
              <meshBasicMaterial
                color={zoneColor}
                wireframe
                transparent
                opacity={0.8}
              />
            </mesh>
          </group>
        )}
        {props.showRoutes &&
          scenario.edges.map((edge) => (
            <RouteSegment
              key={edge.id}
              edge={edge}
              color={edge.id.startsWith('EAST') ? '#55e1d1' : '#f6ba66'}
            />
          ))}
        {props.showNodes &&
          scenario.nodes.map((node) => (
            <mesh
              key={node.id}
              position={[node.position.eastM, 0.4, -node.position.northM]}
              rotation={[-Math.PI / 2, 0, 0]}
            >
              <ringGeometry args={[1.5, 2.2, 24]} />
              <meshBasicMaterial
                color={node.kind === 'HOLD_POSITION' ? '#eac97c' : '#bacbd6'}
              />
            </mesh>
          ))}
        {[
          [80, 0],
          [0, -80],
        ].map(([x, z], index) => (
          <mesh key={index} position={[x!, 0.2, z!]}>
            <boxGeometry args={index === 0 ? [0.7, 0.1, 28] : [28, 0.1, 0.7]} />
            <meshBasicMaterial color="#ffd284" />
          </mesh>
        ))}
        {Object.values(props.state.aircraft).map((aircraft) => (
          <Aircraft
            key={aircraft.id}
            aircraft={aircraft}
            selected={aircraft.id === props.selected}
            select={() => props.select(aircraft.id)}
          />
        ))}
      </Canvas>
    </SceneBoundary>
  );
}
