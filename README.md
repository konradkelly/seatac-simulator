# Sea-Tac Airport & Nearby Airspace Simulator

**Planning package v0.3 + engine foundations — updated 2026-11-21**

A browser-based, autonomous airport operations simulator centered on Seattle–Tacoma International Airport (SEA/KSEA). Its purpose is to model coherent aircraft decisions and airport resource conflicts—not to provide a certified training device or operational ATC guidance.

## Development status and quick start

The previous session supplied the design package below. Development now includes a
headless deterministic timeline, fixed-step clock, seeded random generator, atomic
resource reservations, automatic waiting/retry, and automated tests. Aircraft motion,
synthetic taxi routing, taxi clearances, and guarded ground movement are implemented.
Real airport data, flight/runway controllers, turns, and the browser UI are still
pending. See [`docs/IMPLEMENTATION_STATUS.md`](docs/IMPLEMENTATION_STATUS.md)
for the review, implemented scope, and next slice.

Requires Node.js 20.19+ and npm. From this directory:

```sh
npm ci
npm run check
npm run demo
npm run demo:surface
```

`npm run demo` shows two fictional aircraft IDs competing for a synthetic runway:
SIM101 receives a reservation at tick 1 while SIM202 waits; release at tick 20
allows SIM202 to receive its reservation, which is released at tick 40. It prints
the event timeline and final state. These IDs are resource request participants;
aircraft entities, clearances, and movement are not yet modeled.

`npm run demo:surface` runs the moving aircraft demo: two aircraft initially hold
for taxi clearance, then take turns through a shared synthetic intersection,
accelerate and brake along straight routes, and stop at their destination hold
positions. Logs show both simulated seconds and ticks (1 tick = 0.1 seconds).
This demo populates aircraft, route, clearance, and reservation state. All geometry
and performance values are fictional; no runway entry is modeled.

`npm run test:watch` runs tests
during development. `npm run format` formats source and documentation. There is
no browser development server yet; `SEA-001` remains a design fixture.

## Read in this order

1. [`docs/SPEC.md`](docs/SPEC.md) — product scope, functional requirements, non-goals and acceptance criteria.
2. [`docs/WORLD_MODEL.md`](docs/WORLD_MODEL.md) — world entities, coordinate conventions, taxiway graph, controller ownership and invariants. **Start here when implementing the engine.**
3. [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — modular application, worker messaging, deterministic simulation loop and controller contracts.
4. [`docs/AIRCRAFT_BEHAVIOR.md`](docs/AIRCRAFT_BEHAVIOR.md) — flight-to-ground lifecycle, motion models, clearance rules and failure cases.
5. [`docs/ROADMAP.md`](docs/ROADMAP.md) — development slices, tests, release gates and open decisions.
6. [`src/contracts.ts`](src/contracts.ts) — framework-agnostic TypeScript contracts (types only; **not an implemented simulator**).
7. [`scenarios/SEA-001.json`](scenarios/SEA-001.json) — example fictional four-aircraft scenario using **synthetic stand locations**, pending validated airport topology.

## Initial architectural decisions

- React + TypeScript + React Three Fiber + Three.js, desktop-first.
- Pure TypeScript simulation core in a Web Worker. Optional Node backend deferred.
- Fixed simulation tick, deterministic event ordering, seeded randomness, saved scenario inputs.
- Local East-North-Up coordinates in meters internally; renderer maps `(east, north, up)` to Three.js `(x, z, y)`.
- A 3D airspace trajectory model and a separate directed, attributed surface graph.
- Navigation, permissions, reservations and aircraft motion remain separate concerns.
- An authoritative engine advances world state; UI only sends commands and renders snapshots.
- First release: static Sea-Tac, one arrival, one departure; then a four-aircraft conflict scenario.

## Data policy and accuracy

Sea-Tac's three parallel runways (west→east: 16R/34L, 16C/34C, 16L/34R) and its concourses (A, B, C, D, N, S) are real. The named runways in `SEA-001.json` are real; the scenario's synthetic stands and trajectories are **not** a claim about real gate locations, traffic assignments, or published procedures.

The runtime should never accept unvalidated imported airport geometry as routable. Record an aviation data edition and retrieval date for every dataset; reconcile FAA charts, Port of Seattle publications and OpenStreetMap before enabling real taxi routes. OSM attribution/license obligations must be reviewed before distribution.

## Public sources (accessed 2026-11-09)

- FAA current digital terminal procedure and airport diagram download: https://www.faa.gov/air_traffic/flight_info/aeronav/digital_products/dtpp/
- Port of Seattle maps: https://www.portseattle.org/sea/maps
- Port of Seattle Airfield Training Guide (published 2025; validate against current edition): https://www.portseattle.org/sites/default/files/2025-04/StudyAMA.pdf
- FAA explicit runway crossing procedures: https://www.faa.gov/airports/runway_safety/resources/taxi_to
- OSM aeroway definitions: https://wiki.openstreetmap.org/wiki/Aeroway
- OSM copyright/ODbL: https://www.openstreetmap.org/copyright

_Simulation only: not for navigation, flight planning, air traffic control, or real airport operations._
