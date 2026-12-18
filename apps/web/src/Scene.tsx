import { Component, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { ErrorInfo, ReactNode, RefObject } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { PerspectiveCamera, Vector3 } from 'three';
import type { DirectionalLight, Group, LineSegments } from 'three';
import type {
  AircraftInstance,
  AircraftPose,
  AircraftType,
} from '../../../src/contracts.js';
import type { DebugSnapshot } from '../../../packages/shared/src/simulation-protocol.js';
import type { EngineConfiguration } from '../../../packages/simulation/src/engine.js';
import { getFlights } from '../../../packages/simulation/src/flights.js';
import {
  describeTaxiEdge,
  sampleTaxiLeg,
} from '../../../packages/simulation/src/taxi-path.js';
import { AircraftModel } from './AircraftModel.js';
import { TaxiStrip } from './TaxiPavement.js';
import { RunwayView } from './RunwayView.js';
import { LabelProjector, SceneLabels } from './SceneLabels.js';
import { fitCamera, holdingOutline, sceneExtent } from './camera-framing.js';
import type { CameraMode, SceneExtent } from './camera-framing.js';
import { toScene, toSceneHeading } from './coordinates.js';
import { colorOf } from './presentation.js';
import type { RosterEntry } from './presentation.js';
import { SnapshotMotion, trackAircraft } from './visual-motion.js';

interface SceneProps {
  snapshot: DebugSnapshot;
  config: EngineConfiguration;
  roster: readonly RosterEntry[];
  selected: string;
  select: (id: string) => void;
  cameraMode: CameraMode;
  /** Width covered by the side panel, so the view centers in what remains. */
  coveredRightPx: number;
  showRoutes: boolean;
  showReservations: boolean;
  showNodes: boolean;
}

/** Width of the panel dock on wide screens, including its margin. */
const dockPx = 100;
const groundColor = '#1d3138',
  skyColor = '#122230';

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
  extent,
  coveredRightPx,
  poses,
  focusPoint,
}: {
  mode: CameraMode;
  aircraft: AircraftInstance | undefined;
  extent: SceneExtent;
  coveredRightPx: number;
  poses: VisualPoses;
  focusPoint: RefObject<Vector3>;
}) {
  const { camera, gl, size } = useThree();
  const controls = useRef<OrbitControls | null>(null);
  const focus = useMemo(() => new Vector3(), []);
  const latest = useRef({ aircraft, size, coveredRightPx });
  latest.current = { aircraft, size, coveredRightPx };
  useEffect(() => {
    const orbit = new OrbitControls(camera, gl.domElement);
    orbit.enableDamping = true;
    orbit.minDistance = 60;
    orbit.maxDistance = 40000;
    orbit.maxPolarAngle = Math.PI / 2 - 0.05;
    controls.current = orbit;
    return () => {
      controls.current = null;
      orbit.dispose();
    };
  }, [camera, gl]);
  // Shift the picture sideways so an open panel never covers its center.
  useEffect(() => {
    if (!(camera instanceof PerspectiveCamera)) return;
    camera.setViewOffset(
      size.width,
      size.height,
      (coveredRightPx - (size.width > 650 ? dockPx : 0)) / 2,
      0,
      size.width,
      size.height,
    );
  }, [camera, size, coveredRightPx]);
  const following = mode === 'follow' ? aircraft?.id : undefined;
  useEffect(() => {
    const orbit = controls.current;
    if (!orbit || !(camera instanceof PerspectiveCamera)) return;
    const { aircraft: subject, size: view } = latest.current;
    camera.up.set(0, 1, 0);
    orbit.enablePan = mode !== 'follow';
    if (following && subject) {
      const pose = poses.current.get(subject.id) ?? subject.pose;
      focus.set(...toScene(pose.position));
      camera.position.copy(focus).add(new Vector3(-95, 70, 120));
      orbit.target.copy(focus);
    } else {
      const wide = mode === 'overview' || mode === 'follow';
      const { position, target } = fitCamera(
        wide ? extent.everything : extent.airport,
        mode === 'top'
          ? new Vector3(0, 1, 0.001)
          : extent.compact
            ? new Vector3(0.5, 0.62, 0.6)
            : // Look along the approach when the window is taller than wide.
              wide && view.height > view.width
              ? new Vector3(-0.3, 0.8, 0.6)
              : new Vector3(-0.8, 0.5, 0.33),
        (camera.fov * Math.PI) / 180,
        view.width / view.height,
        // Leave room for the header, playback bar, side panel, and aircraft tags.
        {
          width: Math.max(
            0.35,
            0.92 - (latest.current.coveredRightPx + dockPx) / view.width,
          ),
          height: 0.62,
        },
      );
      camera.position.copy(position);
      orbit.target.copy(target);
    }
    camera.lookAt(orbit.target);
    orbit.update();
  }, [mode, following, camera, extent, focus, poses]);
  useFrame((_, delta) => {
    const orbit = controls.current;
    if (!orbit) return;
    if (mode === 'follow' && aircraft) {
      const pose = poses.current.get(aircraft.id) ?? aircraft.pose;
      focus.set(...toScene(pose.position));
      trackAircraft(camera.position, orbit.target, focus);
    }
    orbit.update(delta);
    focusPoint.current.copy(orbit.target);
  });
  return null;
}

/** One shadow-casting light that stays over whatever the camera is looking at. */
function Sun({ focusPoint }: { focusPoint: RefObject<Vector3> }) {
  const light = useRef<DirectionalLight>(null);
  const { scene } = useThree();
  useEffect(() => {
    const target = light.current?.target;
    if (!target) return;
    scene.add(target);
    return () => {
      scene.remove(target);
    };
  }, [scene]);
  useFrame(() => {
    if (!light.current) return;
    light.current.target.position.copy(focusPoint.current);
    light.current.position
      .copy(focusPoint.current)
      .add(new Vector3(-180, 320, 140));
  });
  return (
    <directionalLight
      ref={light}
      intensity={2.4}
      castShadow
      shadow-mapSize={[2048, 2048]}
      shadow-camera-left={-320}
      shadow-camera-right={320}
      shadow-camera-top={320}
      shadow-camera-bottom={-320}
      shadow-camera-far={900}
      shadow-bias={-0.001}
    />
  );
}

/** Approach centerline and holding pattern, drawn as screen-width lines. */
function ApproachPaths({
  config,
  holderColor,
}: {
  config: EngineConfiguration;
  holderColor: string | undefined;
}) {
  const paths = useMemo(() => {
    const arrival = getFlights(config)[0]?.arrival;
    const direction = config.runways?.directions.find(
      (item) => item.id === arrival?.runwayDirectionId,
    );
    if (!arrival || !direction) return undefined;
    const flat = (points: Parameters<typeof toScene>[0][]) =>
      new Float32Array(points.flatMap((point) => toScene(point)));
    return {
      approach: flat([arrival.approachStart, direction.threshold]),
      holding: arrival.sequencing
        ? flat(holdingOutline(arrival, direction.headingTrueRad))
        : undefined,
    };
  }, [config]);
  if (!paths) return null;
  return (
    <group key={config.scenarioId}>
      <lineSegments>
        <bufferGeometry>
          <bufferAttribute
            attach="attributes-position"
            args={[paths.approach, 3]}
          />
        </bufferGeometry>
        <lineBasicMaterial color="#6f93a8" transparent opacity={0.7} />
      </lineSegments>
      {paths.holding && (
        <lineLoop>
          <bufferGeometry>
            <bufferAttribute
              attach="attributes-position"
              args={[paths.holding, 3]}
            />
          </bufferGeometry>
          <lineBasicMaterial
            color={holderColor ?? '#6f93a8'}
            transparent
            opacity={holderColor ? 0.95 : 0.5}
          />
        </lineLoop>
      )}
    </group>
  );
}

const dropLine = new Float32Array([0, 0, 0, 0, 1, 0]);

function Aircraft({
  aircraft,
  type,
  color,
  selected,
  select,
  poses,
}: {
  aircraft: AircraftInstance;
  type: AircraftType | undefined;
  color: string;
  selected: boolean;
  select: () => void;
  poses: VisualPoses;
}) {
  const group = useRef<Group>(null);
  const drop = useRef<LineSegments>(null);
  useFrame(() => {
    if (!group.current || !drop.current) return;
    const pose = poses.current.get(aircraft.id) ?? aircraft.pose;
    const [x, y, z] = toScene(pose.position);
    group.current.position.set(x, y, z);
    group.current.rotation.set(
      pose.pitchRad,
      toSceneHeading(pose.headingTrueRad),
      -pose.rollRad,
    );
    // Ties an airborne aircraft to the ground beneath it.
    drop.current.visible = y > 5;
    drop.current.position.set(x, 0, z);
    drop.current.scale.set(1, Math.max(y, 0.01), 1);
  }, -1);
  const lengthScale = (type?.lengthM ?? 24) / 24;
  return (
    <>
      <lineSegments ref={drop} frustumCulled={false}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[dropLine, 3]} />
        </bufferGeometry>
        <lineBasicMaterial color={color} transparent opacity={0.6} />
      </lineSegments>
      <group
        ref={group}
        scale={[(type?.wingspanM ?? 20) / 20, lengthScale, lengthScale]}
        onClick={(event) => {
          event.stopPropagation();
          select();
        }}
      >
        <AircraftModel
          color={color}
          tug={
            aircraft.pushbackStatus === 'ATTACHED' ||
            aircraft.pushbackStatus === 'DISCONNECTING'
          }
        />
        {selected && (
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.25, 0]}>
            <ringGeometry args={[15, 15.7, 64]} />
            <meshBasicMaterial color={color} transparent opacity={0.8} />
          </mesh>
        )}
      </group>
    </>
  );
}

export default function Scene(props: SceneProps) {
  const { config, roster } = props;
  const state = props.snapshot.state;
  const poses = useRef<ReadonlyMap<string, AircraftPose>>(new Map());
  const focusPoint = useRef(new Vector3());
  const labelElements = useRef(new Map<string, HTMLElement>());
  const scenario = config.surface!;
  const extent = useMemo(() => sceneExtent(config), [config]);
  const flights = useMemo(() => getFlights(config), [config]);
  const stands = useMemo(
    () => [
      ...new Map(
        flights.flatMap(({ arrivalGround }) =>
          arrivalGround
            ? [[arrivalGround.stand.id, arrivalGround.stand] as const]
            : [],
        ),
      ).values(),
    ],
    [flights],
  );
  const places = useMemo(
    () => [
      ...stands.map((stand) => ({
        id: stand.id,
        text: stand.id,
        position: {
          ...stand.parkingPosition,
          northM: stand.parkingPosition.northM + 65,
          upM: 24,
        },
      })),
      ...(config.runways?.directions ?? []).map((direction) => ({
        id: direction.id,
        text: direction.id,
        position: direction.threshold,
      })),
    ],
    [stands, config],
  );
  const colorFor = (id: string | undefined) => colorOf(roster, id);
  const active = Object.values(state.reservations).filter(
    (reservation) => reservation.status === 'ACTIVE',
  );
  const holderOf = (resourceId: string | undefined) =>
    active.find((item) => item.resourceId === resourceId)?.aircraftId;
  const approachHolder = holderOf(
    flights[0]?.arrival.sequencing?.approachZoneId,
  );
  const intersectionHolder = holderOf('DEMO_INTERSECTION');
  const visible = Object.values(state.aircraft).filter(
    (aircraft) => aircraft.phase !== 'EXITED',
  );
  return (
    <SceneBoundary>
      <Canvas
        shadows="percentage"
        camera={{ position: [145, 180, 175], fov: 47, near: 2, far: 90000 }}
        // Centimeter-high markings stay stable when viewed from kilometers away.
        gl={{ logarithmicDepthBuffer: true }}
        dpr={[1, 1.75]}
        fallback={
          <div className="scene-fallback">
            3D surface view. Use the Traffic panel to inspect aircraft if the
            scene cannot be displayed.
          </div>
        }
      >
        <color attach="background" args={[skyColor]} />
        <fog
          attach="fog"
          args={[skyColor, extent.radiusM * 4, extent.radiusM * 10]}
        />
        <hemisphereLight args={['#cfe6f5', '#2a3b35', 1.3]} />
        <Motion snapshot={props.snapshot} poses={poses} />
        <Camera
          extent={extent}
          mode={props.cameraMode}
          aircraft={state.aircraft[props.selected]}
          coveredRightPx={props.coveredRightPx}
          poses={poses}
          focusPoint={focusPoint}
        />
        <Sun focusPoint={focusPoint} />
        <LabelProjector
          aircraft={visible}
          places={places}
          poses={poses}
          elements={labelElements}
        />
        <mesh
          rotation={[-Math.PI / 2, 0, 0]}
          position={[extent.center.x, -0.6, extent.center.z]}
          receiveShadow
        >
          <circleGeometry args={[extent.radiusM * 8, 64]} />
          <meshStandardMaterial color={groundColor} roughness={1} />
        </mesh>
        <gridHelper
          key={config.scenarioId}
          args={[
            extent.compact ? 400 : 24000,
            extent.compact ? 20 : 24,
            '#2d4650',
            '#263d46',
          ]}
          position={[
            extent.compact ? 0 : Math.round(extent.center.x / 1000) * 1000,
            -0.4,
            extent.compact ? 0 : Math.round(extent.center.z / 1000) * 1000,
          ]}
        />
        {props.showRoutes && (
          <ApproachPaths
            config={config}
            holderColor={
              approachHolder &&
              state.aircraft[approachHolder]?.phase === 'ARRIVAL_SEQUENCING'
                ? colorFor(approachHolder)
                : undefined
            }
          />
        )}
        {stands.map((stand) => {
          const holder = holderOf(stand.clearanceZoneId);
          return (
            <group
              key={stand.id}
              position={toScene(stand.parkingPosition)}
              rotation={[0, toSceneHeading(stand.headingTrueRad), 0]}
            >
              <mesh position={[0, -0.2, 35]} receiveShadow>
                <boxGeometry args={[80, 0.04, 140]} />
                <meshStandardMaterial color="#46555e" roughness={1} />
              </mesh>
              {[-28, 28].map((east) => (
                <mesh key={east} position={[east, 0.2, 0]}>
                  <boxGeometry args={[0.8, 0.06, 55]} />
                  <meshBasicMaterial
                    color={holder ? colorFor(holder) : '#d8c98b'}
                  />
                </mesh>
              ))}
              <mesh position={[0, 0.2, -22]}>
                <boxGeometry args={[20, 0.06, 0.7]} />
                <meshBasicMaterial color="#d8c98b" />
              </mesh>
              <mesh position={[0, 8, -65]} castShadow receiveShadow>
                <boxGeometry args={[100, 16, 25]} />
                <meshStandardMaterial color="#6d7f8c" roughness={0.8} />
              </mesh>
              <mesh position={[0, 9, -52.4]}>
                <boxGeometry args={[94, 6, 0.4]} />
                <meshStandardMaterial
                  color="#9fc3d6"
                  emissive="#31505f"
                  roughness={0.2}
                />
              </mesh>
            </group>
          );
        })}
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
                  color="#3f4e58"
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
            colorFor={colorFor}
          />
        ))}
        {props.showReservations && !config.runways && (
          <group>
            <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.12, 0]}>
              <planeGeometry args={[40, 40]} />
              <meshBasicMaterial
                color={
                  intersectionHolder ? colorFor(intersectionHolder) : '#90a5b8'
                }
                transparent
                opacity={intersectionHolder ? 0.25 : 0.06}
                depthWrite={false}
              />
            </mesh>
            <mesh position={[0, 0.2, 0]}>
              <boxGeometry args={[40, 0.1, 40]} />
              <meshBasicMaterial
                color={
                  intersectionHolder ? colorFor(intersectionHolder) : '#90a5b8'
                }
                wireframe
                transparent
                opacity={0.8}
              />
            </mesh>
          </group>
        )}
        {props.showReservations &&
          scenario.edges.map((edge) => {
            const corridor = edge.conflictZoneIds.find((id) =>
              id.startsWith('PUSHBACK_CORRIDOR'),
            );
            const holder = holderOf(corridor);
            return holder ? (
              <TaxiStrip
                key={`pushback-protection:${edge.id}`}
                edge={edge}
                widthM={38}
                elevation={0.11}
                color={colorFor(holder)}
                opacity={0.22}
              />
            ) : null;
          })}
        {props.showRoutes &&
          scenario.edges.map((edge) => (
            <TaxiStrip
              key={edge.id}
              edge={edge}
              widthM={0.6}
              elevation={0.16}
              color="#a8944f"
            />
          ))}
        {props.showRoutes &&
          visible.flatMap((aircraft) => {
            const route = state.routes[aircraft.activeRouteId ?? ''];
            if (!route || aircraft.flightMode === 'AIR') return [];
            return scenario.edges
              .filter((edge) => route.edgeIds.includes(edge.id))
              .map((edge) => (
                <TaxiStrip
                  key={`route:${aircraft.id}:${edge.id}`}
                  edge={edge}
                  widthM={2.4}
                  elevation={0.2}
                  color={colorFor(aircraft.id)}
                />
              ));
          })}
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
        {visible.map((aircraft) => (
          <Aircraft
            key={aircraft.id}
            aircraft={aircraft}
            poses={poses}
            color={colorFor(aircraft.id)}
            type={scenario.aircraftTypes.find(
              (type) => type.typeId === aircraft.aircraftTypeId,
            )}
            selected={aircraft.id === props.selected}
            select={() => props.select(aircraft.id)}
          />
        ))}
      </Canvas>
      <SceneLabels
        aircraft={visible}
        places={places}
        roster={roster}
        selected={props.selected}
        select={props.select}
        elements={labelElements}
      />
    </SceneBoundary>
  );
}
