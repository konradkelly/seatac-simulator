# System Architecture and Interfaces

**Version:** 0.3 draft · **Architecture type:** modular monolith, simulation-first

## 1. Technology choice

- **UI:** React + TypeScript; controls, selection, HUD and debug panels.
- **3D:** Three.js with React Three Fiber; Blender-authored glTF models; renderer owns interpolation/camera but not operational rules.
- **Sim engine:** pure TypeScript in a browser Web Worker, with testable Node-compatible core logic.
- **Spatial assets:** versioned imported geospatial data (GeoJSON/intermediate JSON), validated runway/taxiway graph and optimized visual mesh assets.
- **Tests:** Vitest for domain tests, optional fast-check for property-based tests, Playwright for UI behavior.
- **Backend:** optional future Node service for shared sessions, authenticated saving and feed ingestion; **not required for MVP**.

## 2. Modules and ownership

```text
apps/web/                      React/R3F app, panels, camera, render assets
packages/simulation/
  engine/                      Clock, deterministic tick pipeline, command/event queue
  airspace/                    Trajectories, sequencing, approach, go-arounds
  runway/                      Runway occupancy, runway slots, entry/crossing authority
  surface/                     Taxi graph routing, ground holds and traffic conflicts
  ramp/                        Pushback and nonmovement-area operations
  gates/                       Stand compatibility and assignment
  turnaround/                  Dependency graph for servicing tasks
  motion/                      Kinematic flight and ground integration
  domain/                      Aircraft entities, constraints, contracts
packages/airport-data/         Import, normalization, validation and provenance
packages/shared/               Serialization schema / common IDs
scenarios/                     Fictional reproducible cases
```

Dependencies flow inward: domain types and pure policies must not import React, Three.js, browser APIs or external data feeds. Controllers depend on shared domain contracts. Cross-controller changes occur through a coordination facade and domain commands/events, **not** by mutating each other's private maps.

## 3. Engine boundary

### Inputs

`InitializeScenario`, `SetRate`, `Pause`, `Resume`, `SelectAircraft` (UI-only), `InjectScenarioEvent` (debug/dev), `StepTicks`, `ResetScenario`.

Only scenario/engine commands change the simulation. User camera and selection state never alter simulation physics.

### Outputs

- `WorldSnapshot`: tick, world revision, aircraft poses/states, runway/stand status, warnings, selected aircraft details.
- `DomainEvent[]`: chronologically ordered facts with tick, stable sequence number, entity ID, type, reason/policy metadata.
- `CommandResult`: accepted/rejected with reason code; not all UI button presses will be valid.

### Worker messaging

```ts
type ToWorker =
  | { kind: 'INIT'; scenarioId: string; seed: number; datasetVersion: string }
  | { kind: 'CONTROL'; action: 'PAUSE' | 'RESUME' | 'RESET' }
  | { kind: 'SET_RATE'; multiplier: 1 | 2 | 5 | 10 }
  | { kind: 'STEP'; ticks: number };

type FromWorker =
  | { kind: 'SNAPSHOT'; snapshot: WorldSnapshot }
  | { kind: 'EVENTS'; items: DomainEvent[] }
  | { kind: 'ERROR'; code: string; detail: string };
```

This is an illustrative interface; full shared contracts should be validated at serialization boundaries.

## 4. Fixed-step processing and deterministic ordering

Recommended initial order per simulated tick (all deterministic):

1. Drain external commands in deterministic sequence-number order.
2. Pop due scheduled events sorted by `(tick, priority, sequenceNumber)`.
3. Reconcile state transitions and release resources freed from prior motion completion.
4. Update high-level schedulers: arrivals/departures, gate and turnaround planning.
5. Gather controller requests, calculate resource/clearance decisions atomically.
6. Generate movement intents that honor state/permissions, reservations and modeled braking distance.
7. Advance each aircraft's position with fixed-step integration, in stable entity-ID order.
8. Check crossing/occupancy/post-motion invariants, record transitions and emit log entries.
9. At a configurable cadence, publish a compact snapshot to the UI.

No `Date.now()`, uncontrolled `Math.random()`, unsorted object iteration as a logical tie-breaker, renderer delta-time stepping or live network calls inside domain logic. The same seed controls all scenario randomness. Persist engine version, scenario version, dataset hash and policy hash with replay metadata.

**Rate change:** a 10× rate executes ten times the _number of fixed ticks_ per wall-clock unit, not one tenfold-larger `dt`. Rendering may skip frames, but the engine must not skip simulation transitions.

## 5. Controller contracts and handoffs

### `ApproachManager`

Input: inbound flight plan, current runway assignment/policy, other trajectories, runway-slot availability.
Output: assigned approach trajectory, recommended speed/path adjustments, landing-window request, go-around decision with reason.

### `RunwayCoordinator` (one authoritative owner per physical runway)

Input: proposed landing/lineup/departure/crossing operations and estimated footprint occupancy windows.
Output: accepted/denied operation slots, runway entry/cross/landing/takeoff clearance, reservation release after full vacating.

### `SurfaceTrafficManager`

Input: aircraft footprint/type, from/to topology nodes, route constraints, current reservations.
Output: valid route or failure reason, allowable next movement segment, hold instruction and crossing _request_ (not runway clearance).

### `RampController`

Input: arrival stand allocation or departure-ready signal and validated ramp templates.
Output: stand approach, apron permission, tug/pushback path reservation, handoff at movement-area boundary.

### `GateManager` / `TurnaroundManager`

Input: aircraft size/role, availability, turnaround tasks and service resource status.
Output: stand assignment, service task events, ready-for-pushback signal. Neither controller moves an aircraft.

### `MotionSystem`

Input: aircraft state, target trajectory/path, authorized movement envelope and aircraft-type constraints.
Output: next pose/motion and threshold-crossing/vacated events. It must not issue its own clearances or invent paths.

**Formal handoffs:**

- Approach→Runway: proposed landing window and approach alignment; runway authority decides landing clearance.
- Runway→Surface: rollout ends and aircraft _fully vacates_ runway protection; surface becomes movement owner.
- Surface→Ramp: aircraft reaches modeled movement-area boundary with a valid ramp authorization.
- Ramp→Gate: airplane parked with brakes set; service tasks become eligible.
- Gate→Ramp: all pre-pushback dependencies satisfied; ramp handles tug and path.
- Ramp→Surface→Runway→Airspace: pushback completed, taxi route authorized, lineup/takeoff granted, then flight engine climbs out.

## 6. Resource manager

Represent permissions as scoped `Clearance` records and space/time allocations as `Reservation` records (see `WORLD_MODEL.md`). A single `ResourceArbiter` maintains conflict-zone allocations; runway authority independently creates runway operation slots using that arbiter.

For competing requests, ordering uses policy priority then request tick and stable aircraft ID. Grants involving multiple conflicting zones must be all-or-nothing. Controller denials produce events and move aircraft into a hold state; they never force motion. Use explicit expiry and revocation rules, and fail closed on corrupt topology or unknown units.

## 7. Motion model boundaries

Airspace uses continuous 3D routes and speed/climb/turn constraints. Surface uses polyline centerlines with kinematic pursuit, limited curvature and acceleration, plus swept-footprint collision/zone checking. Pushback follows a designated tug path and distinct control authority. State handoffs select exactly one active motion mode per aircraft per tick.

No attempt to model full 6-degree-of-freedom aerodynamics, aircraft systems or pilot input in MVP. Aircraft types have separate profile data; values must be labeled approximate until sourced and validated.

## 8. Snapshots, visualization and debugging

The worker periodically emits render-friendly snapshots containing aircraft IDs, pose, velocity, phase, wait reason, active path segments, gate assignment and runway/resource status. The main thread interpolates poses between snapshots at render time, but never extrapolates into a prohibited zone as a _logical_ state change. The dashboard and gizmos use the same authoritative snapshot.

Recommended inspection modes: runway reservations by time; taxi conflict polygons; hold-position boundaries; each aircraft's route and cursor; event timeline with controller/reason codes; graph connectivity diagnostics.

## 9. Failure modes

| Failure                                | Expected safe behavior                                                       |
| -------------------------------------- | ---------------------------------------------------------------------------- |
| No route to stand                      | Hold at safe location, emit `ROUTE_UNAVAILABLE`, do not teleport             |
| Runway operation slot denied           | Queue or go around according to current flight state/policy                  |
| Clearance revoked before entry         | Brake to hold point; if already committed, apply explicit contingency policy |
| Invalid map connectivity               | Reject dataset at import/initialization                                      |
| Aircraft unable to meet scheduled slot | Re-plan timing; release obsolete reservations                                |
| Worker crash                           | Freeze UI state, surface error; reset/reinitialize with saved scenario       |
| Render frame drops                     | Simulation remains correct; skip visual updates, not ticks                   |
| Time acceleration overload             | Backpressure/pause wall-clock progress; never skip logical steps             |

## 10. Operational safety and data concerns

This is an **educational simulation** only. The controller models should never advertise that they reproduce real Sea-Tac ATC or airline dispatch logic. Real-world data imports must be traceable and licensed. Live airport feeds should be kept outside the deterministic domain and converted into logged, versioned replay inputs if adopted later.

## 11. References

- Airport diagram publication hub: https://www.faa.gov/air_traffic/flight_info/aeronav/digital_products/dtpp/
- FAA crossing procedures: https://www.faa.gov/airports/runway_safety/resources/taxi_to
- SEA airfield guide: https://www.portseattle.org/sites/default/files/2025-04/StudyAMA.pdf
