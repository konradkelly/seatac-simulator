# Aircraft Behavior, Movement and State Machines

**Version:** 0.3 draft · Flight and ground behavior are different but share the same aircraft entity.

## 1. Operational phase machine

### Primary lifecycle

```text
SPAWNING_INBOUND
  -> ARRIVAL_SEQUENCING -> APPROACH -> FINAL -> FLARE -> ROLLOUT
  -> RUNWAY_EXIT -> TAXI_IN -> RAMP_IN -> AT_STAND
  -> TURNAROUND -> READY_FOR_PUSHBACK -> PUSHBACK
  -> RAMP_OUT -> TAXI_OUT -> HOLD_SHORT -> LINE_UP
  -> TAKEOFF_ROLL -> INITIAL_CLIMB -> EXITED
```

Optional edges: `APPROACH|FINAL -> GO_AROUND -> ARRIVAL_SEQUENCING`, `HOLD_SHORT -> TAXI_OUT` after hold release, `TURNAROUND -> TURNAROUND_DELAYED`, `TAXI_OUT -> HOLD_SHORT` on blocked zone, `READY_FOR_PUSHBACK -> READY_FOR_PUSHBACK` while no tug/path granted. `AT_STAND` cannot transition directly to `TAKEOFF_ROLL`.

Use one primary phase plus orthogonal task/status dimensions (e.g., `holdReason`, `clearanceState`, `turnaroundTasks`) rather than encoding all possible combinations as dozens of enums.

## 2. Typical phase transition guards

| Transition                    | Guard                                                                           | Event                  |
| ----------------------------- | ------------------------------------------------------------------------------- | ---------------------- |
| Sequencing→Approach           | Valid trajectory and modeled slot plan                                          | `APPROACH_ASSIGNED`    |
| Final→Flare                   | At threshold region and valid descent state                                     | `FLARE_STARTED`        |
| Final→Go-around               | No valid landing clearance/slot by decision point, or explicit scenario trigger | `GO_AROUND_INITIATED`  |
| Flare→Rollout                 | Simulated touchdown detection on runway surface                                 | `TOUCHDOWN`            |
| Rollout→Runway exit           | Speed low enough; reachable validated exit route                                | `RUNWAY_EXIT_STARTED`  |
| Runway exit→Taxi in           | Full aircraft footprint clear of protected zone                                 | `RUNWAY_VACATED`       |
| Ramp in→At stand              | Position within stand pose tolerance; stopped; brakes set                       | `PARKED`               |
| Turnaround→Ready for pushback | All required tasks complete; stand/ramp constraints satisfied                   | `AIRCRAFT_READY`       |
| Ready→Pushback                | Ramp authorization, tug where required, safe pushback path                      | `PUSHBACK_STARTED`     |
| Taxi out→Hold short           | Next protected area unavailable, speed must reduce to stop in time              | `HOLD_SHORT`           |
| Hold short→Line up            | Matching runway entry permission, required zones reserved                       | `RUNWAY_ENTRY`         |
| Line up→Takeoff roll          | Valid takeoff authorization and slot                                            | `TAKEOFF_ROLL_STARTED` |
| Roll→Initial climb            | Meets simplified liftoff conditions                                             | `LIFTOFF`              |
| Climb→Exited                  | Crosses defined world boundary with valid state                                 | `FLIGHT_EXITED`        |

## 3. Arrival guidance (MVP)

A synthetic 3D trajectory consists of entry waypoint(s), a turn or vector to final, runway-aligned final descent and flare. Interpolate along segments with aircraft-specific rate limits. Separate `airSpeed` (flight envelope) and `groundSpeed` (motion relative to surface), using wind consistently where modeled. Heading and track are not interchangeable in crosswind.

The `ApproachManager` proposes landing slot windows and adjusts arrival targets; the `RunwayCoordinator` authorizes runway operations. A late denial may trigger go-around. The go-around uses a distinct 3D escape trajectory and a new approach-slot request; it must not jump backward to the original inbound spawn position.

**Do not pretend synthetic final paths are current real-world approach procedures.** Actual published procedures require correctly sourced waypoints, altitudes, speeds and additional constraints.

## 4. Touchdown and rollout (MVP)

- Flare modifies descent rate and pitch over a short approach-specific envelope.
- Contact occurs only near the runway ground surface within allowed lateral/longitudinal touchdown bounds.
- After touchdown, motion transitions from airspeed-based flight path to ground-roll kinematics, decelerating according to a configured aircraft-type envelope.
- Find a feasible runway exit based on deceleration and turn radius; missing or blocked exit requires rollout to continue or a safe stop, not an impossible sharp turn.
- Publish `RUNWAY_VACATED` only after full aircraft swept volume clears the designated protected zone; at that point release runway physical occupancy.

## 5. Taxi motion

The flight planner requests a topological route. The motion system follows a piecewise path projected onto the taxi surface, using look-ahead steering, capped turn rates and target speed profiles. The target speed must be reduced to stop before an upcoming hold line if the downstream zone is unavailable. Intersection conflicts are detected by resource regions, **not** solely by aircraft center-point distance.

Example controls: `targetSpeedMps`, `targetRouteEdgeId`, `holdAtNodeId`, `allowedZoneIds`. A movement command failing authorization becomes a stop/hold behavior with a logged denial reason.

## 6. Turnaround dependency graph

```text
PARKED
 ├─> UNLOAD_PASSENGERS ─> CLEAN_CABIN ──> BOARD_PASSENGERS ─┐
 ├─> UNLOAD_BAGS ────────> LOAD_BAGS ─────────────────────────┤
 ├─> CATERING / SERVICING (when required) ───────────────────┤
 └─> FUEL_SERVICING (policy-controlled overlap) ─────────────┤
                                                            ↓
                                                  ALL_REQUIRED_DONE
                                                            ↓
                                                   READY_FOR_PUSHBACK
```

Task durations and overlap constraints are **scenario-level approximations**. Task workers can share limited resources; the MVP can simulate tasks without visible people/vehicles. Actual airline/airport operational constraints must not be inferred from a generic dependency diagram.

## 7. Pushback

Precompute a stand-specific tug path and target alignment pose as part of validated airport data. Pushback requires a safe corridor and a ramp permission. Aircraft may have negative local forward velocity while being tugged, but pose integration should remain path-driven rather than applying a simple reverse acceleration to the airplane's normal taxi path. Pushback ends only at a valid taxi-ready location with tug disconnected and movement mode transferred.

## 8. Runway queues and takeoff

A departure may hold at a valid point and request a runway slot. The runway controller evaluates incompatible arrival/crossing/departure windows, physical runway occupancy and the configured conservative separation policy. It may grant lineup before takeoff when those are modeled as distinct actions. A queue order or proposed route must never imply takeoff clearance.

After authorization, aircraft accelerate along the runway heading; the kinematic model applies a configured rotation threshold and transitions to a climb trajectory. In the absence of realistic takeoff-performance data, use clearly labeled model values and do not imply the runway distance computation is operationally valid.

## 9. Limits and acceptance tests

- No visible aircraft teleportation except scenario reset/spawn events.
- Position change per tick is bounded by configured physical limits plus numerical tolerance.
- No unguarded state transition, including go-around and pushback.
- An aircraft does not taxi across a hold line without clearance and compatible protected-area reservation.
- Two flights requesting the same runway resource cannot receive incompatible active slots.
- Aircraft must remain stopped when a route/permission is missing.
- Aircraft completes a controlled arrival, departure, and repeated deterministic replay.

## 10. References

- FAA explicit runway crossing procedures: https://www.faa.gov/airports/runway_safety/resources/taxi_to
- FAA published airport diagrams and approach chart index: https://www.faa.gov/air_traffic/flight_info/aeronav/digital_products/dtpp/
