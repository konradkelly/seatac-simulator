import { Component, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { ErrorInfo, ReactNode, RefObject } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Vector3 } from 'three';
import type { Group } from 'three';
import type {
  AircraftInstance,
  AircraftPose,
  AircraftType,
} from '../../../src/contracts.js';
import type { DebugSnapshot } from '../../../packages/shared/src/simulation-protocol.js';
import { getDebugScenario } from '../../../packages/simulation/src/debug-scenarios.js';
import {
  describeTaxiEdge,
  sampleTaxiLeg,
} from '../../../packages/simulation/src/taxi-path.js';
import { TaxiStrip } from './TaxiPavement.js';
import { RunwayView } from './RunwayView.js';
import { toScene, toSceneHeading } from './coordinates.js';
import { SnapshotMotion, trackAircraft } from './visual-motion.js';

export type CameraMode = 'perspective' | 'top' | 'follow';
interface SceneProps {
  snapshot: DebugSnapshot;
  selected: string;
  select: (id: string) => void;
  cameraMode: CameraMode;
  showRoutes: boolean;
  showReservations: boolean;
  showNodes: boolean;
}

type VisualPoses = RefObject<ReadonlyMap<string, AircraftPose>>;

function Motion({
  snapshot,
  poses,
}: {
  snapshot: DebugSnapshot;
  poses: VisualPoses;
}) {
  const playback = useMemo(() => new SnapshotMotion(), []);
  useLayoutEffect(
    () => playback.receive(snapshot, performance.now()),
    [playback, snapshot],
  );
  // Every mesh and the camera use this exact sample, before the frame is drawn.
  useFrame(() => {
    poses.current = playback.sample(performance.now());
  }, -2);
  return null;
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
  overview,
  poses,
}: {
  mode: CameraMode;
  aircraft: AircraftInstance | undefined;
  overview: { scale: number; centerZ: number };
  poses: VisualPoses;
}) {
  const { camera, gl } = useThree();
  const controls = useRef<OrbitControls | null>(null);
  const focus = useMemo(() => new Vector3(), []);
  const selected = useRef(aircraft);
  selected.current = aircraft;
  useEffect(() => {
    const orbit = new OrbitControls(camera, gl.domElement);
    orbit.enableDamping = true;
    orbit.minDistance = 60;
    orbit.maxDistance = 24000;
    orbit.maxPolarAngle = Math.PI / 2 - 0.05;
    controls.current = orbit;
    return () => {
      controls.current = null;
      orbit.dispose();
    };
  }, [camera, gl]);
  useEffect(() => {
    camera.up.set(0, 1, 0);
    const orbit = controls.current;
    if (!orbit) return;
    orbit.enablePan = mode !== 'follow';
    const { scale, centerZ } = overview;
    if (mode === 'follow' && selected.current) {
      const pose =
        poses.current.get(selected.current.id) ?? selected.current.pose;
      focus.set(...toScene(pose.position));
      camera.position.copy(focus).add(new Vector3(90, 120, 110));
      orbit.target.copy(focus);
    } else {
      if (mode === 'top') camera.position.set(0, 280 * scale, centerZ + 0.01);
      else camera.position.set(145 * scale, 180 * scale, 175 * scale + centerZ);
      orbit.target.set(0, 0, centerZ);
    }
    camera.lookAt(orbit.target);
    orbit.update();
  }, [mode, camera, overview, focus, poses]);
  useFrame((_, delta) => {
    const orbit = controls.current;
    if (!orbit) return;
    if (mode === 'follow' && aircraft) {
      const pose = poses.current.get(aircraft.id) ?? aircraft.pose;
      focus.set(...toScene(pose.position));
      trackAircraft(camera.position, orbit.target, focus);
    }
    orbit.update(delta);
  });
  return null;
}

function Aircraft({
  aircraft,
  type,
  selected,
  select,
  poses,
}: {
  aircraft: AircraftInstance;
  type: AircraftType | undefined;
  selected: boolean;
  select: () => void;
  poses: VisualPoses;
}) {
  const group = useRef<Group>(null);
  useFrame(() => {
    if (!group.current) return;
    const pose = poses.current.get(aircraft.id) ?? aircraft.pose;
    group.current.position.set(...toScene(pose.position));
    group.current.rotation.set(
      pose.pitchRad,
      toSceneHeading(pose.headingTrueRad),
      -pose.rollRad,
    );
  }, -1);
  const color = aircraft.id === 'SIM101' ? '#55e1d1' : '#f6ba66';
  return (
    <group
      ref={group}
      scale={[(type?.wingspanM ?? 20) / 20, 1, (type?.lengthM ?? 24) / 24]}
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
      {(aircraft.pushbackStatus === 'ATTACHED' ||
        aircraft.pushbackStatus === 'DISCONNECTING') && (
        <group>
          <mesh position={[0, 0.65, -14.5]} castShadow>
            <boxGeometry args={[2.8, 1.3, 3.4]} />
            <meshStandardMaterial color="#f6ba66" roughness={0.65} />
          </mesh>
          <mesh position={[0, 0.4, -12]}>
            <boxGeometry args={[0.3, 0.25, 2]} />
            <meshStandardMaterial color="#c8d5dd" />
          </mesh>
        </group>
      )}
      {selected && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.25, 0]}>
          <ringGeometry args={[15, 15.6, 64]} />
          <meshBasicMaterial color={color} transparent opacity={0.7} />
        </mesh>
      )}
    </group>
  );
}

export default function Scene(props: SceneProps) {
  const state = props.snapshot.state;
  const poses = useRef<ReadonlyMap<string, AircraftPose>>(new Map());
  const config = useMemo(
    () => getDebugScenario(state.scenarioId).config,
    [state.scenarioId],
  );
  const scenario = config.surface!;
  const overview = useMemo(() => {
    if (!config.arrival) return { scale: 1, centerZ: 0 };
    const northings = [
      config.arrival.approachStart.northM,
      ...config.runways!.physicalRunways.flatMap((strip) => [
        strip.endpointA.northM,
        strip.endpointB.northM,
      ]),
    ];
    const min = Math.min(...northings),
      max = Math.max(...northings);
    return { scale: (max - min + 500) / 260, centerZ: -(min + max) / 2 };
  }, [config]);
  const active = Object.values(state.reservations).find(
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
        camera={{ position: [145, 180, 175], fov: 47, near: 1, far: 30000 }}
        dpr={[1, 1.75]}
        fallback={
          <div className="scene-fallback">
            3D surface view. Use the Traffic panel to inspect aircraft if the
            scene cannot be displayed.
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
        <Motion snapshot={props.snapshot} poses={poses} />
        <Camera
          overview={overview}
          mode={props.cameraMode}
          aircraft={state.aircraft[props.selected]}
          poses={poses}
        />
        <mesh
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, -0.12, overview.centerZ]}
          receiveShadow
        >
          <planeGeometry args={config.arrival ? [14000, 14000] : [280, 280]} />
          <meshStandardMaterial color="#172a33" roughness={1} />
        </mesh>
        <gridHelper
          args={[
            config.arrival ? 10000 : 260,
            config.arrival ? 100 : 26,
            '#29414c',
            '#203640',
          ]}
          position={[0, -0.04, overview.centerZ]}
        />
        {config.arrivalGround &&
          (() => {
            const stand = config.arrivalGround.stand;
            const position = toScene(stand.parkingPosition);
            const occupied = Object.values(state.reservations).some(
              (reservation) =>
                reservation.resourceId === stand.clearanceZoneId &&
                reservation.status === 'ACTIVE',
            );
            return (
              <group
                position={position}
                rotation={[0, toSceneHeading(stand.headingTrueRad), 0]}
              >
                <mesh position={[0, 0, 35]} receiveShadow>
                  <boxGeometry args={[80, 0.04, 140]} />
                  <meshStandardMaterial color="#34434a" roughness={1} />
                </mesh>
                {[-28, 28].map((east) => (
                  <mesh key={east} position={[east, 0.2, 0]}>
                    <boxGeometry args={[0.5, 0.06, 55]} />
                    <meshBasicMaterial
                      color={occupied ? '#55e1d1' : '#d8c98b'}
                    />
                  </mesh>
                ))}
                <mesh position={[0, 0.2, -18]}>
                  <boxGeometry args={[20, 0.06, 0.7]} />
                  <meshBasicMaterial color="#d8c98b" />
                </mesh>
                <mesh position={[0, 10, -65]} castShadow receiveShadow>
                  <boxGeometry args={[100, 20, 25]} />
                  <meshStandardMaterial color="#52626f" roughness={0.8} />
                </mesh>
              </group>
            );
          })()}
        {scenario.edges
          .filter((edge) => edge.enabled)
          .map((edge) => {
            const extendStart = scenario.edges.some(
              (other) => other.toNodeId === edge.fromNodeId,
            )
              ? 0
              : 16;
            const extendEnd = scenario.edges.some(
              (other) => other.fromNodeId === edge.toNodeId,
            )
              ? 0
              : 16;
            return (
              <group key={edge.id}>
                <TaxiStrip
                  edge={edge}
                  widthM={32}
                  elevation={0.03}
                  color="#303e47"
                  pavement
                  extendStart={extendStart}
                  extendEnd={extendEnd}
                />
                {[-15, 15].map((side) => (
                  <TaxiStrip
                    key={side}
                    edge={edge}
                    widthM={0.25}
                    offsetM={side}
                    elevation={0.08}
                    color="#63716c"
                    extendStart={extendStart}
                    extendEnd={extendEnd}
                  />
                ))}
              </group>
            );
          })}
        {config.runways?.physicalRunways.map((strip) => (
          <RunwayView
            key={strip.id}
            strip={strip}
            reservations={Object.values(state.reservations)}
            showProtection={props.showReservations}
          />
        ))}
        {props.showReservations && !config.runways && (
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
        {props.showReservations &&
          config.turnaroundPushback &&
          scenario.edges
            .filter((edge) =>
              config.turnaroundPushback!.pushbackEdgeIds.includes(edge.id),
            )
            .map((edge) => (
              <TaxiStrip
                key={`pushback-protection:${edge.id}`}
                edge={edge}
                widthM={38}
                elevation={0.11}
                color={
                  Object.values(state.reservations).some(
                    (item) =>
                      item.resourceId === 'PUSHBACK_CORRIDOR_A1' &&
                      item.status === 'ACTIVE',
                  )
                    ? '#856d3e'
                    : '#3b464b'
                }
              />
            ))}
        {props.showRoutes &&
          scenario.edges.map((edge) => (
            <TaxiStrip
              key={edge.id}
              edge={edge}
              widthM={0.45}
              elevation={0.16}
              color={
                edge.id.startsWith('NORTH') || edge.id.startsWith('PUSHBACK')
                  ? '#f6ba66'
                  : '#55e1d1'
              }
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
        {scenario.nodes
          .filter(
            (node) =>
              node.kind === 'HOLD_POSITION' || node.kind === 'RAMP_BOUNDARY',
          )
          .map((node) => {
            const incoming = scenario.edges.find(
              (edge) => edge.toNodeId === node.id,
            );
            const outgoing = config.runways?.crossings.some(
              (crossing) => crossing.holdNodeId === node.id,
            )
              ? scenario.edges.find((edge) => edge.fromNodeId === node.id)
              : undefined;
            if (!incoming && !outgoing) return null;
            const leg = describeTaxiEdge(incoming ?? outgoing!);
            const pose = sampleTaxiLeg(leg, incoming ? leg.lengthM : 16);
            const heading = pose.headingTrueRad;
            const position = toScene(pose.position);
            position[1] += 0.2;
            return (
              <mesh
                key={node.id}
                position={position}
                rotation={[0, toSceneHeading(heading), 0]}
              >
                <boxGeometry args={[28, 0.1, 0.7]} />
                <meshBasicMaterial color="#ffd284" />
              </mesh>
            );
          })}
        {Object.values(state.aircraft)
          .filter((aircraft) => aircraft.phase !== 'EXITED')
          .map((aircraft) => (
            <Aircraft
              key={aircraft.id}
              aircraft={aircraft}
              poses={poses}
              type={scenario.aircraftTypes.find(
                (type) => type.typeId === aircraft.aircraftTypeId,
              )}
              selected={aircraft.id === props.selected}
              select={() => props.select(aircraft.id)}
            />
          ))}
      </Canvas>
    </SceneBoundary>
  );
}
