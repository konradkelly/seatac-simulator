# Product Specification — Sea-Tac Airport Operations Simulator

**Version:** 0.3 draft · **Date:** 2026-11-09 · **Status:** planning; no code is yet implemented

## 1. Product objective

Create an interactive 3D representation of Seattle–Tacoma International Airport (KSEA), plus a conceptual surrounding terminal airspace, in which aircraft autonomously approach, land, taxi, park, undergo turnaround, push back, depart and climb out. Users primarily observe, inspect and modify _simulated_ traffic scenarios.

**North-star experience:** select any aircraft and understand its route, constraints, operational state, wait reason, and next scheduled action. All visible behavior derives from one deterministic simulation engine.

### Success measures

- At least one aircraft completes approach → landing → runway vacated → stand arrival without manual position edits.
- At least one aircraft completes stand → turnaround → pushback → taxi → takeoff → exit simulation boundary.
- Four-aircraft `SEA-001` scenario demonstrates scheduling contention, with no conflicting resource grants.
- Identical scenario/configuration/seed produce identical ordered event logs on the same engine build.
- Users can pause, change rate, select aircraft, and see a route/clearance/occupancy diagnostic overlay.

## 2. Scope

### In scope, initially

1. Accurate relative position, orientation and scale of the three runways and recognizably arranged terminals.
2. A **validated subset** of Sea-Tac's taxiway, apron and parking-stand graph; the entire field is not required in the first vertical slice.
3. Fixed south-flow runway configuration (16-series), with runway assignments configurable rather than assumed to reflect real-world preferences.
4. Simulated arrivals starting inside a configurable 20–30-nautical-mile radius (design boundary, **not** an official airspace boundary).
5. Simplified 3D approach, touchdown, deceleration, taxi, pushback, takeoff and climb kinematics.
6. Shared runway, gate, holding point and crossing resource models with explicit clearances and reservations.
7. Fictional schedules and scenarios, named aircraft types, a selectable aircraft-follow camera and a basic operations dashboard.
8. Deterministic seed-based replay, automated invariants and event logs.

### Deferred

- Precise instrument flight procedures and advanced radar vectoring; complex dependent parallel-runway operations.
- Weather-driven runway transitions, wake turbulence categorization and detailed landing separation rules.
- Detailed ramp equipment and personnel animations, passenger flows, terminal interiors and airport economics.
- Live ADS-B ingestion, real-time weather/NOTAM integration, multiplayer and external data persistence.
- Certified flight dynamics, ATC training, real-world safety decision support.

## 3. Geographic and operational reality

KSEA has three north/south parallel runways, from west to east: 16R/34L, 16C/34C, 16L/34R. The passenger facility includes Concourses A, B, C, D, N, and S. Start from a dated FAA airport diagram and cross-check runway and taxiway geometry. Port of Seattle identifies taxiways A, B and T as important north/south routes in its airfield training material; its guide is a reference, not a substitute for up-to-date aeronautical publications.

**No invented routable geometry:** Until imported surface links, holding positions and parking-stand coordinates pass validation, synthetic stand/edge IDs may exist only in explicitly marked demo scenarios. Do not render those as authoritative Sea-Tac taxiway routings.

## 4. User stories

| ID    | Story                            | Acceptance                                                                                 |
| ----- | -------------------------------- | ------------------------------------------------------------------------------------------ |
| US-01 | Explore a 3D SEA scene           | 3 runways and simplified terminal placement render in correct relative order/scale         |
| US-02 | Select and follow an aircraft    | Dashboard displays ID/callsign, phase, speed, altitude, route, clearance and wait reason   |
| US-03 | Watch a complete arrival         | Aircraft follows assigned trajectory, touches down, decelerates, vacates and reaches stand |
| US-04 | Watch a complete departure       | Aircraft becomes ready, pushes back, taxis, queues, takes off and exits region             |
| US-05 | See traffic coordinate safely    | Conflicting segment/runway grants are rejected; aircraft stop before blocked zones         |
| US-06 | Pause/fast-forward/replay        | Simulation tick advances only under clock control; same seed/log is reproducible           |
| US-07 | Investigate controller decisions | Event log explains route assignment, denied requests, queueing and clearance issuance      |

## 5. Interaction and visualization

- Camera modes: free/orbit; elevated tower-style; selected-aircraft follow; optional top-down airspace view.
- HUD: simulation time (UTC), rate and pause, runway flow, active aircraft, arrival/departure queue counts.
- Aircraft inspector: current phase, coordinates, groundspeed, altitude MSL and AGL if terrain is available, assigned resources, ETA estimates explicitly marked as simulation estimates, reason for holding.
- Debug toggles: graph nodes/edges; hold lines; proposed route; resource reservations and active conflicts; state transition history.
- Scenario inputs: seed, aircraft mix/count, arrival offsets, initial states, flow and weather preset.

## 6. Performance targets (engineering targets, not guarantees)

- Desktop-first responsive rendering near 60 FPS at 1080p for a modest scene.
- First vertical slice: 1–4 active aircraft. Expansion target: 40 active aircraft without blocking UI interactions.
- Simulation fixed time step: 0.1s simulated; render independently. Under acceleration, execute all relevant simulation ticks rather than stretching the timestep.
- Pure engine tests can run headless without Three.js, DOM or WebGL.

## 7. Safety and authenticity constraints

- All routes and separation policies are **simulation approximations** until validated; label them as such.
- Ground/ATC boundary: a taxi route does not itself confer runway crossing permission. Separate crossing permission is required for each runway.
- Protected zones cannot have simultaneous incompatible active allocations. Aircraft must hold before a failed authorization.
- Arrival operations must check runway scheduling/occupancy; a failed or withdrawn landing opportunity can trigger a modeled go-around.
- Weather reduces allowed movement speeds or alters performance only according to documented scenario rules, not arbitrary hidden behavior.

## 8. Data provenance, versioning and licensing

Data pipeline outputs `airportManifest` containing `airportCode`, dataset version, reference coordinate, source URLs, retrieval dates, chart effective period and warnings. Maintain the original geographic data and normalized simulation entities as separate artifacts. Convert only validated source records into routable geometry. When using OpenStreetMap, preserve attribution and evaluate ODbL obligations when publishing derived data.

## 9. Definition of MVP

MVP complete when `SEA-ARRIVAL-01` and `SEA-DEPARTURE-01` pass deterministic, headless acceptance tests using a validated subset of Sea-Tac geometry, then the render client can observe both end-to-end. The next acceptance milestone is `SEA-001` involving two arrivals, one departure and one parked aircraft.

## 10. Sources

- FAA current airport diagram and terminal procedure downloads: https://www.faa.gov/air_traffic/flight_info/aeronav/digital_products/dtpp/
- SEA terminal maps: https://www.portseattle.org/sea/maps
- Port SEA airfield study guide: https://www.portseattle.org/sites/default/files/2025-04/StudyAMA.pdf
- FAA runway crossing procedure: https://www.faa.gov/airports/runway_safety/resources/taxi_to
- OpenStreetMap license: https://www.openstreetmap.org/copyright
