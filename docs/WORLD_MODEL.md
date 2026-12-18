# World Model & Domain Contracts

**Version:** 0.3 draft · **Primary implementation reference**

## 1. Core idea

The simulation contains one authoritative `WorldState` with **immutable reference data** (`AirportDataset`, aircraft-type definitions, operational policy, scenario definition) and **mutable simulation state** (`Aircraft`, active reservations, assigned routes, resources, weather, events, clock). The browser renderer receives copies of state projections; it never mutates `WorldState`.

```text
Scenario inputs ─────┐
Airport dataset ─────┤
Aircraft profiles ───┼─> SimulationEngine.tick() ─> WorldSnapshot ─> 3D/UI
Policy configuration ┤                   │
Seeded RNG ──────────┘                   └─> Ordered domain event log
```

## 2. Coordinate and time conventions

- Source geography: WGS84 latitude/longitude and source elevation with datum/units recorded.
- Internal 3D: local **East-North-Up** meters relative to a fixed published-origin coordinate near SEA; fields are `eastM`, `northM`, `upM`.
- Rendering transform: Three.js `(x, y, z) = (eastM, upM, -northM)`; the implemented adapter preserves handedness. Aircraft noses point along local `-Z`; clockwise-from-north heading maps to negative Three.js Y rotation. This replaces the planning draft's reflected `+northM` mapping.
- Keep `altitudeMslM` and `terrainHeightMslM` separate so AGL is well-defined; no silent interchange of AGL and MSL.
- Persist simulation timestamps in integer ticks; `tickSeconds = 0.1` for v0.1; UTC only for display or scenario entry. Do not couple simulation to wall clock.
- Ground headings are in radians, clockwise from true north; use explicit conversion before orienting Three.js objects. Wind vectors use the same frame with documented meteorological convention.
- Data imported from geographic coordinates must be converted via a valid WGS84/ECEF→ENU transform, not by treating latitude/longitude degrees as planar meters.

## 3. Immutable reference entities

### `AirportDataset`

- Airport code, center/source origin, effective edition, source provenance.
- `RunwayPhysical`: uniquely identified strip, endpoints, width, elevations, protected-zone geometry.
- `RunwayDirection`: 16C and 34C, for example, are **opposite operational directions of one physical runway**, not two unrelated runways. Each has approach alignment, threshold and nominated entry points.
- `TaxiNode`: intersection, holding point, runway entry, stand anchor, pushback endpoint or ordinary path vertex.
- `TaxiEdge`: directed connection with polyline geometry, length, turn/access constraints, zone membership and limits. For bidirectional travel create explicitly directed edges or an explicitly declared reversible relationship.
- `Stand`: physical parking position and orientation, supported aircraft dimensions, apron/taxilane connections, linked passenger gate if any, and pushback templates.
- `ConflictZone`: named polygon/region or logical resource; examples include runway strip, protected runway entry, narrow taxilane, shared taxiway intersection, stand clearance envelope.
- `AirspaceFix` / `FlightPathTemplate`: named waypoints and 3D legs, **synthetic first, procedure-based later**.

### `AircraftType`

- `typeId`, wingspan, length, minimum turning radius, default taxi speed limit, acceleration and braking constraints, approach/rotation/climb envelopes, supported stands.
- Profiles are initial modeled values, not certified aircraft performance data.

### `OperationalPolicy`

- Runway-mode configuration, route restrictions, turnaround durations, queue priorities, buffer windows, approach sequencing policy, go-around triggers, reservation timeouts and event priority rules.
- All policy assumptions have explicit test cases and are versioned with the scenario.

## 4. Mutable entities

### `AircraftInstance`

- Identity: immutable instance ID, displayed callsign and `aircraftTypeId`.
- Pose: ENU center/ground contact coordinates and heading/pitch/roll; velocity and acceleration.
- Operational phase and state-entry tick.
- Active flight plan/trajectory or surface route cursor (never both as active motion authorities at the same time).
- Assigned stand/runway; controller ownership domain; current clearance IDs; reserved resources; wait reason.
- Turnaround task state, estimated readiness and current service dependencies.

### Shared resources

| Resource kind                | Ownership               | Busy condition                                                            |
| ---------------------------- | ----------------------- | ------------------------------------------------------------------------- |
| Runway operation slot        | `RunwayCoordinator`     | Incompatible predicted arrival, crossing or departure windows overlap     |
| Runway protected zone        | `RunwayCoordinator`     | Runway envelope is occupied or reserved for conflicting movement          |
| Runway crossing              | `RunwayCoordinator`     | Crossing entry conflicts with active runway operation and lacks clearance |
| Taxi conflict zone           | `SurfaceTrafficManager` | Aircraft footprints / reserved intervals conflict                         |
| Apron taxilane/pushback area | `RampController`        | Movement envelope occupied or reserved incompatibly                       |
| Parking stand                | `GateManager`           | Assigned or occupied by an incompatible aircraft                          |
| Service resource             | `TurnaroundManager`     | Crew/equipment allocation unavailable                                     |

**Important:** A runway _direction_ schedules operations on a shared physical runway resource. Two opposite runway ends cannot independently grant contradictory occupancy.

The synthetic crossing slice implements this mapping in `RunwayCoordinator`.
Runway-direction bookings retain the shared physical resource until explicit
release. A crossing route names one crossing definition, starts at its nominated
hold, and claims both crossing and physical-runway zones atomically. Only then
can runway authority issue `RUNWAY_CROSS`, scoped to one physical strip and entry
node. The initial implementation accepts straight perpendicular crossings of a
level rectangular strip. Its entry/exit nodes lie on the modeled strip boundaries;
real-world protected-area geometry and aviation data validation remain pending.

## 5. Clearance vs reservation vs route

These are deliberately different objects:

- **Route**: intended path, derived from valid geometry. It does not confer authority or guarantee that physical space will be free.
- **Clearance**: controller-issued scope for one aircraft and permitted action (e.g. taxi within area, cross runway 16C at specified entry, line up, take off, land); records issuance, scope, expiry and revocation.
- **Reservation**: a scheduled or immediate claim on a _conflict resource_ with start/end ticks and status, used to arbitrate incompatible movement.

The synthetic departure handoff supports an explicit `continuesRequestId`: a new
retained bundle can acquire distinct resources while the same aircraft still owns
its nominated active retained parent bundle. Only that parent is exempt from
conflict checking; other operations, including independent requests for the same
aircraft, still compete normally. This is one continuing movement with overlapping
protection during controller handoff, not permission to enter a runway. The prior
claims are released only after the full footprint and remaining route clear their
protected envelope.

- **Motion intent**: desired next speed/waypoint, subject to clearance and reservation constraints; not a position update.

Example crossing transaction:

1. Taxi plan reaches holding point before runway 16C.
2. Ground traffic requests crossing, referencing that runway **specifically**.
3. Runway coordinator checks projected runway slots, protection window and entry occupancy.
4. If permissible, transactionally creates a crossing clearance and reserves required conflict zones.
5. Motion controller is permitted to traverse; reservation releases only once aircraft's tail/footprint clears the protected boundary.
6. If denied, aircraft brakes and stops before its hold line. A future controller tick may retry.

No clearance may be inferred from the existence of the planned route. No protected-zone entry without both permission and conflict-compatible resources.

## 6. Taxiway graph

- Graph nodes represent **physical intersection/hold/stand positions**; polyline vertices used purely for curvature need not all be routing nodes.
- Edges are directed and carry geometry, access constraints, speed limits and `conflictZoneIds`.
- Implemented synthetic guidance supports level straight edges and explicit `CIRCULAR_ARC`
  edges, with a center in ENU metres and clockwise/counterclockwise direction.
  For arcs, `lengthM` is analytic arc length; sampled centerline chords are visualization
  samples. Endpoints, radius, sample direction, and tangent continuity are validated.
  Bare polyline corners are rejected rather than rounded implicitly.
- Aircraft footprint and swept turn envelope must fit the route's usable width/turn envelope.
- Use A* with a baseline cost of expected travel time + turn penalties + optional bounded congestion penalty. Heuristic must remain admissible if optimality is required; otherwise document weighted A* tradeoff.
- Holding positions must split graph edges where entry into a controlled zone requires explicit authorization.
- Routing should return `RoutePlan`, `unroutable`, or `invalidData`, not silently draw an off-network line.

## 7. Flight path model

- `AirspaceTrajectory` contains 3D legs (initially synthetic entry, vectors, final and climb-out). Each leg has speed envelope, target altitude/vertical-speed limits, flyover/flyby behavior and tolerance.
- Arrival sequencing allocates proposed runway landing windows and checks separation policy **before** authorizing touchdown, then runway occupancy must still be valid.
- A go-around transitions from approach/final to a separate escape/reattempt trajectory; it does not merely restart an animation.
- Initial version must explicitly label approach and separation behavior as simplified—not a reproduction of a current published STAR or ILS procedure.

The implemented synthetic sequencing uses two logical conflict zones. `APPROACH_FIX`
covers the fix and its holding pattern, so one aircraft at a time may be there; a
flight that is due while it is taken enters later. `RUNWAY_EXIT_HOLD` covers the
place where an arrival stops after leaving the runway. Landing permission requires
the physical runway and that exit hold together, in one atomic bundle, so an aircraft
never lands without somewhere to stop. If either is taken, the aircraft flies a
racetrack lap lasting a whole number of ticks back to the fix and asks again. The
fix is released once the next aircraft could enter with the configured spacing, and
the exit hold once the full footprint reaches the ramp boundary.

The implemented synthetic departure continues from the retained taxi hold. Runway
control first grants `LINE_UP`, scoped to the physical strip, departure direction,
and entry node. The aircraft follows the validated connector and stops aligned;
ground protection releases only when the full footprint and remaining straight
departure path are clear. Separate `TAKEOFF` authority then permits the roll.
The still-air model uses configured acceleration and liftoff speed, smooth rotation,
and continuous altitude/vertical speed through the initial climb. Runway occupancy
persists until the full bounding-circle footprint passes the departure end, even
after liftoff. Resource estimates cannot expire an occupied runway. The model has
no wake-separation policy, wind, engine-out, or rejected-takeoff procedure yet.

## 8. Atomic allocation and deadlock policy

- Resource requests are sorted by stable request priority, requested tick, and aircraft ID for deterministic ties.
- Claim all simultaneously required conflict resources atomically (all-or-nothing), not one at a time, to avoid partial-claim deadlocks.
- Use bounded horizon reservations on future taxi segments; aircraft may hold while waiting on downstream reservations.
- Release occupancy based on **full vehicle footprint leaving** a protected zone; not when the aircraft center crosses a line.
- If no safe route exists, remain stopped and emit a reason-coded event; do not teleport or force progress.
- Reevaluate failed requests after relevant resource-release events or a bounded retry interval.

## 9. Invariants (assert in development and automated tests)

- `I01`: every aircraft operational phase is a member of the state-machine definition.
- `I02`: no pair of incompatible active reservations overlap in time on the same resource.
- `I03`: no aircraft footprint enters a runway protected zone without a matching valid clearance and reservation.
- `I04`: crossing clearance applies to exactly one physical runway and the nominated crossing location.
- `I05`: runway entries and exits release occupancy only after complete aircraft clearance.
- `I06`: at most one incompatible aircraft occupies a stand at a time.
- `I07`: no ground movement leaves validated taxi/taxilane route envelopes, except explicitly defined pushback templates.
- `I08`: no flight-mode motion engine and ground-mode motion engine command the same aircraft during one tick.
- `I09`: all state-changing commands have deterministic ordering and produce auditable outcome events.
- `I10`: fixed initial dataset + scenario + seed + engine version => identical event log and key final state.
- `I11`: any approach clearance/go-around decision uses runway protection and modeled sequencing constraints.
- `I12`: positions and heights use one documented coordinate frame and datum; no unmarked unit conversion.

## 10. Import pipeline and quality gates

`raw sources → normalized geometry → connectivity/attribute validation → manually verified critical crossings/holds/stands → versioned airport dataset → simulation`.

Minimum validators:

- Every referenced ID exists and is unique; edge endpoints connect within configured tolerance.
- Runway physical strips have distinct reciprocal directions but shared occupancy resource.
- Every routable runway entry has an associated hold point and protected zone.
- All enabled stands have a reachable entry and pushback path compatible with chosen test aircraft.
- No directionally contradictory or unbounded-speed edges; no self-intersecting spuriously joined lines.
- Source metadata, coordinates/units, data date and licenses are preserved.
- A human reviews the first real-world graph, particularly crossings and ramp/movement-area boundaries.

## 11. Open questions (tracked, not silently assumed)

1. Which first validated stand and taxi route from a current edition of the SEA airport diagram?
2. Which precise aircraft family/profile and minimum turn/speed envelopes to use for the first end-to-end tests?
3. First arrival and departure on a single physical runway for controller testing or separate runways for a visual scenario?
4. Detailed arrival separation policy and runway occupancy window after first single-aircraft prototype?
5. How to store and serve attribution-bearing derived OSM geometry when publishing?

## 12. Sources

- FAA d-TPP/airport diagrams: https://www.faa.gov/air_traffic/flight_info/aeronav/digital_products/dtpp/
- SEA airport map: https://www.portseattle.org/sea/maps
- SEA Airfield Training Guide (2025): https://www.portseattle.org/sites/default/files/2025-04/StudyAMA.pdf
- FAA crossing requirements: https://www.faa.gov/airports/runway_safety/resources/taxi_to
- OSM aeroway definitions: https://wiki.openstreetmap.org/wiki/Aeroway
