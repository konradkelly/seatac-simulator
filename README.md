# Sea-Tac Airport & Nearby Airspace Simulator

**Planning package v0.3 + engine foundations — updated 2026-12-18**

A browser-based, autonomous airport operations simulator centered on Seattle–Tacoma International Airport (SEA/KSEA). Its purpose is to model coherent aircraft decisions and airport resource conflicts—not to provide a certified training device or operational ATC guidance.

## Development status and quick start

The previous session supplied the design package below. Development now includes a
headless deterministic timeline, fixed-step clock, seeded random generator, atomic
resource reservations, automatic waiting/retry, and automated tests. Aircraft motion,
synthetic taxi routing, taxi clearances, and guarded ground movement are implemented.
A local React / React Three Fiber browser view now renders worker-driven snapshots,
with playback controls, aircraft inspection, overlays, and a decision timeline.
Analytic curved taxi guidance, scoped runway crossing authority, and a synthetic
arrival/landing/runway-exit controller and ground/ramp handoff to a stand are
implemented. Turnaround service dependencies and protected reverse pushback extend
the arrival through a seventh debug scenario. An eighth continues through outbound
ramp/ground handoffs and taxi-out to a protected runway hold.
A ninth completes runway lineup, separately authorized takeoff, and climb-out.
A tenth runs three flights at once: staggered arrivals hold at the approach fix and
share one runway, the taxi lanes, and two stands. Real airport data remains pending.
See [`docs/IMPLEMENTATION_STATUS.md`](docs/IMPLEMENTATION_STATUS.md)
for the review, implemented scope, and next slice.

Requires Node.js 20.19+ and npm. From this directory:

```sh
npm ci
npm run check
npm run dev
```

Open **http://127.0.0.1:5173/**. The simulation opens paused on **Three flights /
shared runway**. Select **Run** (or press Space) and use 10× to watch the full
28-minute case. Reset returns to the same initial state.
The scene fills the window, with controls floating over it. Use the left-hand dock
to open **Traffic**, **Aircraft**, **Resources**, **Timeline**, or **Display** panels.
One panel opens at a time; click its dock button again or its close button to hide
it. In normal window mode, Escape also closes the panel. Selecting an aircraft in
the traffic list or scene opens its inspector. Playback remains available in the
bottom bar while panels display live simulation data.

The camera buttons above the scene switch between **Overview** (everything,
including the approach), **Airport**, **Top**, and **Follow** (the selected
aircraft, also the F key). Drag to rotate and scroll to zoom, including in
**Follow** mode; following preserves your angle and distance as the aircraft moves,
and returns to Overview once that aircraft has left. **Display** contains the route,
reservation, and node overlays. Each aircraft has one color, used in the scene and
in every panel.

The landscape, terminal, tower, trees, and parked cars are fictional decoration and
do not affect the simulation. Landing gear retracts after takeoff and extends on the
way in. The jet bridge and the fuel, catering, and baggage vehicles follow the
service tasks of the aircraft at each stand.

In **Three flights / shared runway**, SIM101 lands first and parks at DEMO-A1.
SIM202 (due at 75.0s) and SIM303 (due at 420.0s) circle in a holding pattern until
the runway and the stopping place beyond its exit are both free. SIM202 uses DEMO-A2;
SIM303 reuses DEMO-A1 after SIM101 leaves it. The flights depart at 783.1s, 1253.7s,
and 1660.3s.

Use the **Scenario** selector in the header for the other cases:
choose **Curved taxi departures** for two 90-degree taxi turns after the shared
intersection. Switching scenarios resets and pauses the run; reset preserves the
selected scenario. The straight case lasts 60 simulated seconds; the curved case
lasts 120. The curved layout caps speed to respect its configured turning limit.
Choose **Hold short / runway crossing** for a 60-second case: a scripted runway
booking blocks the aircraft until 20.0s. Crossing additionally needs a clearance
for the physical runway and nominated entry, independently of ground taxi permission.
Choose **Manual crossing request** for an interactive 120-second case. Open
**Aircraft**, select SIM101, and press **Request runway crossing**. Requests are
queued at the next simulation tick, including when paused. Run or step to process
them; the controller will wait for ground permission and runway availability.
The inspector shows the queued scope and expiry. Ground taxi permission and the
20-second scripted booking still run automatically. Without your request, the
aircraft remains stopped even after the runway becomes free.
Choose **Arrival / landing / runway exit** for a 180-second isolated flight case.
The synthetic narrowbody approaches at **140 knots**, follows a three-degree descent
into a short flare, and lands on a fictional 3,000m runway. It touches down at 46.6s,
begins exiting at 91.2s, clears the runway with its full modeled footprint at 107.9s,
and stops beyond it at 131.8s. Aircraft speed displays use **knots (kt)**; internal
engine units remain meters per second. Follow camera is useful for inspecting the
approach. This slice stops with the route to a stand pending.
Choose **Arrival to stand** for the complete synthetic arrival-to-parking case
(six simulated minutes). After stopping clear of the runway, the aircraft receives
ground permission at 134.9s, taxis to the ramp boundary, stops for handoff at 186.2s,
receives separate ramp permission at 189.2s, and parks at **DEMO-A1** at 241.0s.
The stand stays reserved while occupied; taxi and ramp lanes are released after
parking. The Aircraft and Resources panels show stand assignment, ramp permission,
and occupancy. Use 10× playback and the Follow camera to watch the full sequence.
Choose **Arrival / turnaround / pushback** to continue from parking through seven
dependent service tasks, separate ramp pushback permission, and a curved reverse
tug path. Services finish at 301.1s; pushback starts at 306.1s, stops at 407.8s,
and completes tug disconnection at 410.8s. The Aircraft panel shows service progress
and tug status. The stand is then released, while the occupied corridor and lanes
stay protected. This case ends stopped at the taxi-ready position; later scenarios
continue through taxi-out and departure. Service durations and tug performance are compressed
fictional values. Desktop Chrome checks cover this sequence, pause/step/reset,
follow-camera rendering, and resource/timeline displays.
Choose **Arrival to departure hold** to continue past pushback. Ramp permission
starts forward movement at 413.9s. The aircraft stops at the ramp boundary at
501.3s, receives separate ground permission at 504.3s, clears the protected ramp
area at 541.4s, and stops short of **DEMO-01** at 595.3s. Runway entry, lineup,
and takeoff are not authorized by taxi permission. The outbound taxi lane and hold
remain reserved while the aircraft waits. This fictional case lasts 15 simulated
minutes; the original pushback-only case remains available.
Choose **Full arrival / turnaround / departure** to continue through runway entry
and climb-out. Lineup starts at 598.4s and stops on the centerline at 630.5s,
releasing the cleared taxi lane and hold. Separate takeoff permission starts the
roll at 635.5s. The aircraft lifts off at 672.8s, clears the departure end with its
full footprint at 687.1s, and exits the modeled area at 713.6s. The inspector shows
line-up and takeoff permissions independently. Runway protection remains held after
liftoff until the full aircraft clears the departure end. This is a fictional,
still-air intersection departure, with a 145 kt liftoff speed and 6 m/s climb.
The top-right fullscreen icon optionally
hides browser chrome when supported; Escape exits browser fullscreen first.
Hidden browser tabs auto-pause.

For headless demos:

```sh
npm run demo
npm run demo:surface
npm run demo:curves
npm run demo:runway
npm run demo:arrival
npm run demo:arrival -- --blocked
npm run demo:stand
npm run demo:stand -- --stand-busy
npm run demo:turnaround
npm run demo:turnaround -- --corridor-busy
npm run demo:taxi-out
npm run demo:taxi-out -- --lane-busy
npm run demo:departure
npm run demo:departure -- --runway-busy
npm run demo:departure -- --hold-takeoff
npm run demo:traffic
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

`npm run demo:curves` runs the same curved case headlessly. SIM101 completes at
48.6 simulated seconds; SIM202 starts at 48.7s and completes at 96.3s. Both follow
40m-radius curves and stop at destination holds. These are modeled values rather
than aircraft performance specifications.

`npm run demo:runway` shows the hold, booking release, crossing permission, nose
entry at 27.4s, full-length runway vacating at 35.5s, and final stop at 41.6s.
`RUNWAY-OP` represents a scripted retained booking, not an animated arrival/departure.
Both fictional runway directions share one protected resource. Protection remains
held conservatively until the crossing aircraft stops beyond the strip.

`npm run build` builds the engine plus a static browser app in `dist/web`.
`npm run preview` serves that production build at **http://127.0.0.1:4173/**.
`npm run check` checks all TypeScript targets, runs tests and formatting checks,
builds both targets, and smoke-tests the bundled worker using Node message transport.
`npm run test:watch` runs tests during development; `npm run format` formats files.
The blocked arrival CLI case demonstrates a separate climbing go-around when the
initial runway request is denied; it does not land or teleport back to its start.
It retains 140 kt, climbs at a modeled 6 m/s, flies straight for 20 seconds, then
follows a 20-degree-bank turn with a speed-derived radius of about 1,453m. It exits
the modeled airspace at 83.4s. These are illustrative performance assumptions in
still air, not a manufacturer flight model or a published KSEA missed approach.
`npm run demo:stand` runs the complete arrival to stand. With `--stand-busy`, an
existing stand reservation keeps the arriving aircraft stopped clear of the runway
until the booking releases at 180.0s; it then taxis and parks at 286.1s. The blocker
is a resource booking, not an animated second aircraft. This variation is available
through the CLI and tests; the browser's **Arrival to stand** case starts with a
free stand.
`npm run demo:turnaround -- --corridor-busy` adds a logical ramp booking after parking.
It keeps the ready aircraft at the stand until the corridor releases at 450.0s;
pushback then completes at 556.7s. The blocker is a resource booking, not an animated
vehicle. This variant is available in the CLI and tests.
`npm run demo:taxi-out -- --lane-busy` holds the outbound taxi lane until 600.0s.
The aircraft stays at its protected pushback endpoint without partial route claims;
after the lane releases, it completes taxi-out to the hold at 781.4s. This blocker
is a logical resource booking rather than a moving second aircraft.
`npm run demo:departure -- --runway-busy` holds outside until a reciprocal-direction
booking releases at 700.0s, then departs and exits at 815.2s. With `--hold-takeoff`,
the aircraft lines up and remains stopped; its runway reservation stays active
beyond the estimated end, and no takeoff clearance is issued. These variants are
headless safety demonstrations; the browser runs the normal departure.
`npm run demo:traffic` prints the decision log of the three-flight case.

`SEA-001` remains a design fixture. The browser runs ten synthetic debug cases.

## Stack

- **Interface:** React 19 and TypeScript, built with Vite.
- **3D view:** React Three Fiber 9 and Three.js, with procedural aircraft and scene geometry.
- **Simulation:** pure TypeScript, fixed 0.1s ticks, running inside a module Web Worker.
- **Checks:** Vitest, separate engine/browser/worker type checks, Prettier, and GitHub Actions.

The app needs WebGL for the 3D view. No backend, account, external imagery, or live
airport feed is required. Event exports contain the current decision log, not a
complete resumable simulation save.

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
- Local East-North-Up coordinates in meters internally; renderer uses Three.js `(x, y, z) = (east, up, -north)` with aircraft noses along local `-Z`.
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
