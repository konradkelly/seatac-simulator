import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  SnapshotMotion,
  trackAircraft,
} from '../apps/web/src/visual-motion.js';
import { toScene } from '../apps/web/src/coordinates.js';
import { DebugSimulationSession } from '../packages/simulation/src/debug-session.js';
import type { DebugSnapshot } from '../packages/shared/src/simulation-protocol.js';

function session() {
  const result = new DebugSimulationSession();
  result.handle({ kind: 'LOAD_SCENARIO', scenarioId: 'SYNTHETIC-ARRIVAL-01' });
  return result;
}

function frame(tick: number, eastM: number, heading = 0): DebugSnapshot {
  const snapshot = session().snapshot();
  snapshot.paused = false;
  snapshot.state.tick = tick;
  snapshot.revision = tick;
  snapshot.state.aircraft.SIM101!.pose.position.eastM = eastM;
  snapshot.state.aircraft.SIM101!.pose.headingTrueRad = heading;
  return snapshot;
}

describe('renderer snapshot playback and follow camera', () => {
  it('interpolates known positions and the short heading arc, clamping at received states', () => {
    const motion = new SnapshotMotion(100);
    const from = frame(0, 0, (359 * Math.PI) / 180);
    const to = frame(1, 10, Math.PI / 180);
    const original = structuredClone(to);
    motion.receive(from, 0);
    motion.receive(to, 100);
    expect(motion.sample(50).get('SIM101')!.position.eastM).toBe(0);
    const middle = motion.sample(150).get('SIM101')!;
    expect(middle.position.eastM).toBe(5);
    expect(middle.headingTrueRad).toBeCloseTo(2 * Math.PI, 8);
    expect(motion.sample(200).get('SIM101')!.position.eastM).toBe(10);
    expect(motion.sample(5000).get('SIM101')!.position.eastM).toBe(10);
    expect(to).toEqual(original);
  });

  it('does not move backwards when a delayed packet arrives after a held frame', () => {
    const motion = new SnapshotMotion(100);
    motion.receive(frame(0, 0), 0);
    motion.receive(frame(1, 10), 100);
    expect(motion.sample(400).get('SIM101')!.position.eastM).toBe(10);
    motion.receive(frame(4, 40), 400);
    expect(
      motion.sample(400).get('SIM101')!.position.eastM,
    ).toBeGreaterThanOrEqual(10);
    expect(motion.sample(500).get('SIM101')!.position.eastM).toBe(40);
    motion.receive(frame(2, 20), 600); // An obsolete revision must not rewind playback.
    expect(motion.sample(700).get('SIM101')!.position.eastM).toBe(40);
  });

  it('shows pause, step, reset, and rate changes immediately without blending across runs', () => {
    const sim = session(),
      motion = new SnapshotMotion();
    motion.receive(sim.snapshot(), 0);
    sim.handle({ kind: 'RESUME' });
    motion.receive(sim.pump(100), 100);
    sim.handle({ kind: 'PAUSE' });
    const paused = sim.snapshot();
    motion.receive(paused, 110);
    expect(motion.sample(110).get('SIM101')).toEqual(
      paused.state.aircraft.SIM101!.pose,
    );
    sim.handle({ kind: 'STEP', ticks: 10 });
    const stepped = sim.snapshot();
    motion.receive(stepped, 120);
    expect(motion.sample(120).get('SIM101')).toEqual(
      stepped.state.aircraft.SIM101!.pose,
    );
    sim.handle({ kind: 'RESUME' });
    motion.receive(sim.pump(100), 220);
    sim.handle({ kind: 'SET_RATE', rate: 10 });
    const faster = sim.snapshot();
    motion.receive(faster, 230);
    expect(motion.sample(230).get('SIM101')).toEqual(
      faster.state.aircraft.SIM101!.pose,
    );
    sim.handle({ kind: 'RESET' });
    const reset = sim.snapshot();
    motion.receive(reset, 240);
    expect(motion.sample(240).get('SIM101')).toEqual(
      reset.state.aircraft.SIM101!.pose,
    );
    sim.handle({ kind: 'LOAD_SCENARIO', scenarioId: 'SYNTHETIC-TAXI-01' });
    const taxi = sim.snapshot();
    motion.receive(taxi, 250);
    expect(motion.sample(250).get('SIM101')).toEqual(
      taxi.state.aircraft.SIM101!.pose,
    );
  });

  it('preserves orbit rotation and zoom as the subject moves and when selection jumps', () => {
    const camera = new PerspectiveCamera(47, 1, 1, 30000);
    camera.position.set(90, 120, 110);
    const orbit = new OrbitControls(camera);
    orbit.enableDamping = true;
    orbit.rotateLeft(Math.PI / 3);
    orbit.rotateUp(Math.PI / 12);
    orbit.dollyIn(0.7);
    // Let the user's rotation damping settle before checking for camera-induced drift.
    for (let index = 0; index < 600; index++) orbit.update(1 / 60);
    const chosenOffset = camera.position.clone().sub(orbit.target);
    expect(chosenOffset.distanceTo(new Vector3(90, 120, 110))).toBeGreaterThan(
      20,
    );
    const focus = new Vector3();
    for (let index = 0; index < 500; index++) {
      focus.set(-index * 2, 100 + index / 4, -4000 + index * 3);
      trackAircraft(camera.position, orbit.target, focus);
      orbit.update(1 / 60);
      expect(
        camera.position.clone().sub(orbit.target).distanceTo(chosenOffset),
      ).toBeLessThan(1e-6);
      expect(orbit.target.distanceTo(focus)).toBeLessThan(1e-9);
    }
    // Another selected aircraft / reset changes the focus without discarding the user's view.
    focus.set(500, 200, 6000);
    trackAircraft(camera.position, orbit.target, focus);
    orbit.update(1 / 60);
    expect(
      camera.position.clone().sub(orbit.target).distanceTo(chosenOffset),
    ).toBeLessThan(1e-6);
  });

  it.each([1, 2, 5, 10] as const)(
    'keeps the aircraft centered through actual 50ms worker pumps at %sx',
    (rate) => {
      const sim = session();
      sim.handle({ kind: 'SET_RATE', rate });
      sim.handle({ kind: 'RESUME' });
      const initial = sim.snapshot();
      const packets = [{ time: 0, snapshot: initial }];
      let lastTick = 0;
      for (let time = 50; time <= 3000; time += 50) {
        const snapshot = sim.pump(50);
        if (snapshot.state.tick !== lastTick) {
          packets.push({ time, snapshot });
          lastTick = snapshot.state.tick;
        }
      }
      const finalState = sim.snapshot().state;
      const motion = new SnapshotMotion();
      const camera = new PerspectiveCamera(47, 1.7, 1, 30000);
      const target = new Vector3(
        ...toScene(initial.state.aircraft.SIM101!.pose.position),
      );
      camera.position.copy(target).add(new Vector3(90, 120, 110));
      const offset = camera.position.clone().sub(target);
      let nextPacket = 0,
        previousNorth = initial.state.aircraft.SIM101!.pose.position.northM;
      for (let renderFrame = 0; renderFrame <= 180; renderFrame++) {
        const time = (renderFrame * 1000) / 60;
        while (
          nextPacket < packets.length &&
          packets[nextPacket]!.time <= time
        ) {
          const packet = packets[nextPacket++]!;
          motion.receive(packet.snapshot, packet.time);
        }
        const pose = motion.sample(time).get('SIM101')!;
        expect(pose.position.northM).toBeLessThanOrEqual(previousNorth + 1e-9);
        const position = new Vector3(...toScene(pose.position));
        trackAircraft(camera.position, target, position);
        camera.lookAt(target);
        camera.updateMatrixWorld();
        const screen = position.clone().project(camera);
        expect(Math.abs(screen.x)).toBeLessThan(1e-9);
        expect(Math.abs(screen.y)).toBeLessThan(1e-9);
        expect(
          camera.position.clone().sub(target).distanceTo(offset),
        ).toBeLessThan(1e-9);
        previousNorth = pose.position.northM;
      }
      expect(sim.snapshot().state).toEqual(finalState);
    },
  );
});
