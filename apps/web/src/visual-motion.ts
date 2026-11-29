import type { AircraftPose } from '../../../src/contracts.js';
import type { DebugSnapshot } from '../../../packages/shared/src/simulation-protocol.js';
import { Vector3 } from 'three';

interface Frame {
  snapshot: DebugSnapshot;
  receivedAtMs: number;
}

function angleBetween(from: number, to: number, alpha: number): number {
  return from + Math.atan2(Math.sin(to - from), Math.cos(to - from)) * alpha;
}

/** Renderer-only delay: interpolate received poses, never predict a future engine state. */
export class SnapshotMotion {
  private frames: Frame[] = [];
  constructor(private readonly delayMs = 120) {}

  receive(snapshot: DebugSnapshot, receivedAtMs: number): void {
    const latest = this.frames.at(-1)?.snapshot;
    const sameRun =
      latest?.runId === snapshot.runId &&
      latest.state.scenarioId === snapshot.state.scenarioId;
    if (sameRun && snapshot.revision <= latest.revision) return;
    if (
      !sameRun ||
      snapshot.paused ||
      latest?.paused ||
      latest?.rate !== snapshot.rate ||
      snapshot.state.tick <= latest.state.tick
    ) {
      // Pause, step, reset, and rate changes immediately show the authoritative pose.
      this.frames = [];
    }
    this.frames.push({ snapshot, receivedAtMs });
    if (this.frames.length > 16) this.frames.shift();
  }

  sample(nowMs: number): ReadonlyMap<string, AircraftPose> {
    const poses = new Map<string, AircraftPose>();
    if (!this.frames.length) return poses;
    const renderAt = nowMs - this.delayMs;
    while (this.frames.length > 2 && this.frames[1]!.receivedAtMs <= renderAt)
      this.frames.shift();
    const from = this.frames[0]!,
      to = this.frames[1] ?? from;
    const interval = to.receivedAtMs - from.receivedAtMs;
    const alpha =
      interval > 0
        ? Math.max(0, Math.min(1, (renderAt - from.receivedAtMs) / interval))
        : 1;
    for (const aircraft of Object.values(to.snapshot.state.aircraft)) {
      const previous = from.snapshot.state.aircraft[aircraft.id]?.pose;
      const current = aircraft.pose;
      if (!previous || from === to) {
        poses.set(aircraft.id, current);
        continue;
      }
      const lerp = (a: number, b: number) => a + (b - a) * alpha;
      poses.set(aircraft.id, {
        position: {
          eastM: lerp(previous.position.eastM, current.position.eastM),
          northM: lerp(previous.position.northM, current.position.northM),
          upM: lerp(previous.position.upM, current.position.upM),
        },
        headingTrueRad: angleBetween(
          previous.headingTrueRad,
          current.headingTrueRad,
          alpha,
        ),
        pitchRad: angleBetween(previous.pitchRad, current.pitchRad, alpha),
        rollRad: angleBetween(previous.rollRad, current.rollRad, alpha),
      });
    }
    return poses;
  }
}

/** Move the entire orbit with its subject, preserving the user's angle and zoom. */
export function trackAircraft(
  cameraPosition: Vector3,
  orbitTarget: Vector3,
  aircraftPosition: Vector3,
): void {
  cameraPosition.add(aircraftPosition).sub(orbitTarget);
  orbitTarget.copy(aircraftPosition);
}
