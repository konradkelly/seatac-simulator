# Roadmap, Test Plan and Implementation Slices

**Version:** 0.3 draft · Prioritize a tested vertical slice, not dozens of disconnected visual features.

## M0 — Foundation and contracts

### Deliverables

- Monorepo or single repo with `apps/web`, `packages/simulation`, `packages/airport-data`, `packages/shared`.
- TypeScript strict configuration, Vitest, lint/format, CI and minimal R3F scene.
- Domain type contracts, state-machine transition table, pure seeded PRNG and fixed simulation clock.
- `AirportDataset` manifest schema and import/validation pipeline skeleton.

### Gate

- Engine unit tests run without browser/WebGL.
- Every scenario command/event has a stable serializable schema; no direct Three.js types in core.
- Identical seed produces identical logs for a simple simulated event timeline.

## M1 — Airport data and static world

### Deliverables

- Establish current FAA airport-diagram edition and date.
- Import three physical runways plus two directions each; make correct runway label/geometry pairing explicit.
- Import and validate a **small connected** taxiway/stand subset; synthetic demo topology kept clearly separate.
- Simplified terminal meshes and aircraft model in local ENU coordinates.
- Free/orbit and aircraft-follow camera; runway and graph debug overlays.

### Gate

- Rendered runway order west-to-east 16R/34L, 16C/34C, 16L/34R.
- Graph validity checks pass; origin, datum, projections and units tested.
- At least one real validated stand is reachable via surface graph, or announce that scenario remains synthetic (do not silently promote it).

## M2 — One complete arrival

### Deliverables

- `ApproachManager`, runway slot/clearance, simplified approach guidance and touchdown/rollout.
- Taxi route and basic local-speed pursuit; stand alignment and parking.
- Detailed event timeline; safe hold and failure paths.

### Gate

- `SEA-ARRIVAL-01` completes: entry → approach → touchdown → rollout → vacate → taxi → park.
- No runway entry/vacate events without valid guards; no world-state mutation from UI.

## M3 — One complete departure

### Deliverables

- Stand task dependency graph, readiness, pushback template and ramp control.
- Taxi out, hold-short and runway slot queue; lineup/takeoff authorization and climb out.
- Aircraft-type-specific configured kinematics.

### Gate

- `SEA-DEPARTURE-01` completes without position edits.
- Denied runway entry produces hold, never a crossing.

## M4 — Four-aircraft scenario and scheduling

### Deliverables

- Fictional `SEA-001`: two arrivals, one departing, one parked in turnaround.
- Conflict zones, atomic reservations, stable arbitration ordering, go-around branch.
- Pause/1×/2×/5×/10×, replay and saveable deterministic event log.
- Dashboard, diagnostics and controller reason codes.

### Gate

- Same seed/dataset/policy/engine version reproduces exact event ordering and final state.
- No incompatible conflict-resource overlap, stand double-assignment, or unauthorized runway entry.
- Schedule intentionally creates at least one denied or delayed operation that resolves safely.

## M5 — Additional operational fidelity and polish

- Expand real SEA taxiway graph and stands after per-segment validation.
- Add gate compatibility, multiple types and service resource constraints.
- North-flow policy and runway configuration transitions.
- Weather effects, lighting, airport sound, vehicles and more detailed meshes.
- More accurate approach/departure procedure templates from dated aviation datasets, and a separate historical-replay adapter if desired.

## Test strategy

### Unit

- Coordinate transform and reciprocal-runway mapping.
- Graph traversal, holding point splitting, inaccessible route refusal.
- Aircraft phase transition guards, speed and turn bounds.
- Clearance scope/expiry/revocation, resource arbitration, timeout/release.
- Stand matching and turnaround dependency completion.

### Integration

- Arriving flight receives runway window, lands, releases physical runway occupancy after full vacating.
- Departure cannot cross hold point on route alone.
- Two aircraft competing for one conflict zone cannot both be granted overlap.
- High-speed clock produces same event log as 1× for identical simulated ticks.
- Go-around produces a new trajectory and re-sequencing without position reset.

### Property-based / generative

- Arbitrary request ordering does not create incompatible simultaneous grants.
- Every generated route consists of connected traversable edges.
- Repeated reserve/release cycles produce no leaked active allocations.
- Every event-bearing transition is in the allowed state machine.

### Visual and interaction

- Compare fixed-camera screenshots with accepted airport reference geometry.
- Inspect aircraft on runway centerline, stand orientation, camera-follow interpolation.
- UI commands never change sim time when paused, unless explicit step command.

## Proposed first 10 implementation tickets

1. Establish TypeScript workspace and Vitest/CI.
2. Define `WorldState`, events, commands and deterministic ordering.
3. Implement `SimulationClock`, scheduler and seeded PRNG.
4. Add WGS84→ECEF→ENU converter with unit tests.
5. Define `RunwayPhysical`/`RunwayDirection`, `TaxiGraph`, `Stand` and `ConflictZone` validation.
6. Acquire dated current airport chart, define small validated SEA dataset; document attribution.
7. Implement runways+taxiway graph debug renderer in Three.js.
8. Implement atomic `ResourceArbiter` with denial/expiry/release tests.
9. Implement one aircraft following a deterministic ground path with hold-line guard.
10. Implement first approach→landing→vacate test without graphics, then render it.

## Decision register

| ID      | Decision                                                        | Status                |
| ------- | --------------------------------------------------------------- | --------------------- |
| ADR-001 | Desktop-first web simulator, React/R3F                          | Proposed, recommended |
| ADR-002 | Pure TS deterministic engine in worker                          | Proposed, recommended |
| ADR-003 | WGS84 source, local ENU internal coordinates                    | Proposed, recommended |
| ADR-004 | Airspace trajectories separate from taxi graph                  | Proposed, recommended |
| ADR-005 | Runway permission distinct from route and resource reservation  | Proposed, recommended |
| ADR-006 | Simulated, not live, flight data for MVP                        | Proposed, recommended |
| ADR-007 | Synthetic `SEA-001` stands until validated real geometry exists | Proposed, recommended |

## Major risks and mitigations

| Risk                                        | Mitigation                                                                     |
| ------------------------------------------- | ------------------------------------------------------------------------------ |
| Incomplete OSM runway/taxiway relationships | Validate against dated FAA diagrams, manually inspect crossings and hold nodes |
| Realism scope creep                         | Narrow vertical slices, explicit deferred features                             |
| Aircraft clipping/conflict                  | Swept-envelope zones, authoritative reservations, speed/hold limits            |
| Non-deterministic simulations               | Fixed ticks, seeded randomness, stable request/event ordering                  |
| Poor frame rate                             | Worker engine, instanced meshes/LOD, bounded snapshot rate                     |
| Misleading ATC fidelity                     | Label simulation policies; do not use operationally                            |
| Reuse of mapping data                       | Record provenance; implement attribution and review ODbL obligations           |

## Next action

Foundation tooling, deterministic clock/RNG/timeline, atomic resource arbitration,
and the first straight-line synthetic taxi demo are implemented. Run `npm run check`
for the headless checks and `npm run demo:surface` for two aircraft taking turns
through a shared taxi intersection. This does not complete M0, M1, or the full
departure/arrival milestones; see [implementation status](IMPLEMENTATION_STATUS.md).

The worker-backed React/R3F debug scene is now implemented: run `npm run dev` for
pause, rate controls, aircraft selection, routes, resource overlays, and the event
timeline. The automated checks cover 99 tests plus the production worker transport.
The scene now fills the viewport, with toggleable Traffic, Aircraft, Resources,
Timeline, and View panels, persistent playback, and optional browser fullscreen.
Desktop Chrome visual checks cover the scene, fullscreen entry/exit, live panel
data, selection, camera switching, Escape dismissal, and reset. Mobile and remaining
overlay/download interaction checks are still pending.

Curved taxi guidance is implemented using explicit level circular arcs, tangent
joins, minimum turn-radius checks, and a modeled lateral acceleration speed cap.
Select **Curved taxi departures** in the View panel or run `npm run demo:curves`.
The original straight case remains available. Automated coverage is now 116 tests
plus the production worker transport, including scenario loading and replay.
Visual verification of the new curves remains pending after Computer Use stopped
because it could not confidently determine the browser URL for policy enforcement.

Physical runway ownership and scoped crossing authority are now implemented for
the synthetic **Hold short / runway crossing** case. Opposite runway directions
share protection; taxi clearance alone cannot permit a crossing. Run
`npm run demo:runway` or choose the third scenario in View. Automated coverage is
143 tests plus worker transport checks across all three cases; new runway visuals
remain pending browser QA.

An interactive fourth case, **Manual crossing request**, now lets users request
crossing from the Aircraft panel. The worker queues requests at the next tick;
the existing controller still checks permissions and resources. The inspector
shows pending scope/expiry, with duplicate, invalid, completed, and late requests
rejected. All 157 tests and the bundled-worker checks pass; UI click-through remains
pending.

An isolated synthetic arrival slice is now implemented: choose **Arrival / landing /
runway exit** or run `npm run demo:arrival`. It acquires landing permission and runway
protection, flies final, touches down, decelerates, exits on an arc, and stops clear.
A denied initial runway grant produces a climbing go-around (`-- --blocked` in the
CLI). All 174 tests and production-worker checks pass. New arrival visuals remain
pending verification; stand arrival and multi-aircraft approach sequencing are still
incomplete.

The sixth case, **Arrival to stand**, now extends that arrival through separate
ground and ramp permissions to parking at DEMO-A1. It reserves the route and stand
atomically, waits clear of the runway if blocked, and keeps the stand occupied
after releasing taxi/ramp lanes. Run `npm run demo:stand`, optionally with
`-- --stand-busy`, or select the sixth browser case. The original arrival fixture
remains available. Automated coverage is now 227 tests plus bundled-worker
completion/reset checks; the new apron and stand visuals remain pending browser QA.

The seventh case, **Arrival / turnaround / pushback**, now continues from parking
through seven dependent service tasks, ramp pushback permission, tug checks, and a
curved reverse path. The aircraft stops before tug disconnection and stand release;
the occupied corridor and lanes remain protected pending taxi-out. Run
`npm run demo:turnaround`, optionally with `-- --corridor-busy` to exercise a safe
stand hold and retry. All 276 tests and bundled-worker checks pass.

Desktop Chrome verification on 2026-11-29 covers arrival-to-stand rendering,
service progress and dependencies, tug connection/reverse motion/disconnection,
follow camera, pause/step/reset, stand release, corridor retention, and the event
timeline. The previous Computer Use URL-confidence blocker did not recur on retry.
Mobile, remaining overlay/download interactions, and the earlier crossing scenarios
still need their separate UI checks.

Next, continue from the protected pushback endpoint through ramp/ground handoff,
taxi-out, hold-short, lineup, takeoff and climb-out. Release retained pushback lanes
only after the full aircraft moves clear. This remains an M3 partial slice, not a
completed departure. Real-world Sea-Tac geometry and multi-aircraft arrival
sequencing remain separate tasks.
