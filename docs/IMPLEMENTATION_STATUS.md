# Implementation status

Updated 2026-12-19.

## Review of the previous session

The v0.3 package contained five planning documents, domain-only TypeScript contracts,
and the fictional `SEA-001` scenario. It contained no executable simulator, package
configuration, dependency lockfile, tests, assets, or validated airport dataset.
The supplied directory also had no Git metadata.

The design separates authoritative simulation state from rendering and distinguishes
routes, clearances, and reservations. Keep these boundaries as implementation grows.

Gaps to resolve:

- `SEA-001` references missing topology, trajectory, aircraft performance, turnaround,
  and policy definitions. It is a design fixture and cannot yet be loaded as a simulation.
- No imported airport geometry has been validated. Synthetic tests remain explicitly synthetic.
- `TURNAROUND_DELAYED` appears as a phase in the behavior document, but not in the
  phase union. Represent delays through orthogonal task/wait status as that document recommends.
- The planning ENU-to-Three mapping reflected handedness. The browser slice resolves
  this with `(east, up, -north)` and negative Y yaw for clockwise true headings.
  Cardinal mapping is tested; perspective and top-down views have been checked in Chrome.
- Replay persistence needs versioned scenario, policy, dataset, and engine identities,
  plus scheduler and RNG state. A world snapshot alone is not a resumable save file.

## First implemented slice

Roadmap tickets 1–3 are started: strict TypeScript tooling, Vitest, formatting,
build scripts, a GitHub Actions workflow, an explicit-state Mulberry32 PRNG, a
100 ms fixed clock, and an ordered scheduled-event timeline using `WorldState`.
Lower numeric event priorities run first; insertion order breaks ties. The engine
starts paused at tick zero. Events must be scheduled at future integer ticks.
Explicit stepping works while paused, and rate changes alter tick counts rather
than timestep size. State reads and scheduled payloads are detached copies.

`npm run demo` executes synthetic runway resource contention. It does not execute
`SEA-001`, control aircraft, grant clearances, or move aircraft.
The engine has no browser, React, Three.js, or network dependency. The modules use
the planned `packages/simulation` directory; full workspace packages can be added
as the web and airport-data modules acquire implementations. Original contracts
remain at `src/contracts.ts` until the shared/domain split is needed.

M0 remains incomplete: lint rules, a full lifecycle transition table with guards,
full domain-command serialization validation, and the airport-data manifest/import
pipeline still need implementation. Debug clock commands, worker transport, and
the minimal R3F scene are now implemented. CI is configured for GitHub pushes and pull
requests; its remote execution is separate from the local checks below.

## Resource reservation slice

`ResourceArbiter` now validates logical conflict-zone definitions and grants
multi-resource bundles atomically. Requests sort by priority (lower first), request
tick, aircraft ID, then request ID using locale-independent string ordering.
Conflicts are symmetric even if only one zone declares the relationship; they are
not transitive. Distinct resources in one bundle may conflict with each other
because they belong to the same operation. Separate overlapping requests, including
ones from the same aircraft, still conflict. Unknown resource IDs, duplicate IDs,
invalid times, and corrupt zone references are rejected before batch mutation.

Booking intervals use integer ticks and are half-open `[startsTick, endsTick)`.
Future bookings progress from `SCHEDULED` to `ACTIVE` to `EXPIRED`. Explicit release
releases every live reservation belonging to a request. Historical records remain
available; granted request IDs cannot be reused. Returned records are detached copies.

The engine accepts optional `conflictZones` configuration and exposes:

- `scheduleResourceRequest(tick, { id, aircraftId, resourceIds, durationTicks,
priority?, maxWaitTicks? })`: schedules an immediate-duration claim at that future
  tick. A blocked request automatically retries every tick; the entire duration
  starts when it is granted. Defaults: priority 0, maximum wait 300 ticks.
- `scheduleResourceRelease(tick, requestId)`: schedules release of the whole granted
  bundle. A release before a grant logs `RESOURCE_RELEASE_REJECTED`; it does not
  cancel a queued request. Releasing an already released/expired bundle is a no-op.

Each engine tick first updates reservation expiry, then applies releases ordered by
request ID, then times out overdue waiters, processes surface clearances, and
arbitrates generic and surface requests in one batch. After that, surface motion
advances, finished journeys release their resources, and generic timeline events
are emitted. A generic waiter can receive a grant on its deadline;
it times out on the following tick. Waiting is logged once per request, with a
blocking reservation ID; grants, releases, expiry, and timeout are also logged.
This slice uses participant IDs without spawning aircraft entities. Clearances
and routes remain empty, and resource reservations never confer movement permission.

Expiry here only frees a logical booking. Movement now uses explicit-release
protection as described below. General geometry-based footprint occupancy is still pending.

The resource-only slice passed 54 tests, including varied conflict request ordering, repeated
allocation/expiry cycles, all-or-nothing denial, future interval boundaries,
automatic retry, bounded waiting, detached state, and identical state/event logs
at 1×, 2×, 5×, and 10× with reversed request submission. Type checks, formatting,
build, and the resource-only CLI demo also passed.

## Synthetic surface movement slice

`npm run demo:surface` runs two actual aircraft entities over fictional perpendicular
160 m taxi paths. Both initially wait for explicit taxi permission. At tick 10
(1.0 seconds), both receive scoped `TAXI` clearances. SIM101 receives the shared
intersection reservation; SIM202 holds at its initial position until SIM101 stops
at its destination at tick 276 (27.6 seconds). SIM202 starts on tick 277 and finishes
at tick 543 (54.3 seconds). Both finish stopped in `HOLD_SHORT`, waiting for a future
runway controller. This is not the full departure lifecycle or the `SEA-001` scenario.

The implementation adds:

- `TaxiGraph`: directed shortest-travel-time routing, stable ID tie breaking, disabled
  edge and aircraft dimension filtering, and structural/centerline/reference checks.
  No route means `ROUTE_UNAVAILABLE` and no motion. This is synthetic graph validation,
  not approval of real airport data or a general spatial collision validator.
- Guarded `HOLD_SHORT -> TAXI_OUT -> HOLD_SHORT` transitions. Starting taxi requires
  both an active route-scoped ground clearance and the complete resource bundle.
  Stopping at the destination requires zero speed. Other phases are rejected.
- `scheduleTaxiClearance(tick, aircraftId, validForTicks)`, enabled by optional
  `surface` engine configuration. Clearance is never inferred from a route or grant.
  Permission must cover the entire planned movement before it starts. Short/expired
  permissions leave the aircraft stopped; expired permissions can be replaced.
  Surface waits retry while permission remains sufficient; they do not use the
  generic request API's `maxWaitTicks` timeout.
- A rest-to-rest acceleration/cruise/braking profile, sampled every 0.1 simulated
  seconds. The whole-route speed is capped by the slowest edge and aircraft limit.
  Every tick updates ENU pose, groundspeed, route cursor, and phase state.
- Optional `retainUntilReleased` on arbiter requests, recorded as
  `releasePolicy: EXPLICIT` on reservations. Estimated end ticks do not expire these
  claims; they block even future conflicting bookings until explicit release.
  Existing future claims also prevent a new retained claim. This conservative policy
  reserves the whole route and releases only at the final stopped destination.
  Route endpoints must leave at least half an aircraft length outside each protected
  segment. In the supplied fixture, tests also check the two aircraft footprints
  remain separate throughout every tick. Earlier release on vacating each zone,
  general swept-volume checks, and concurrent use of nonconflicting segments remain pending.

The `surface:` request namespace is reserved to the surface controller. Generic
scheduled releases cannot free a moving aircraft's protected route. Inputs and
state projections remain detached from authoritative state. The controller rejects
curved or sloped routes, ramp edges, runway-entry nodes, and runway protected/crossing
resources. Mid-route clearance revocation, dynamic rerouting, weather changes,
and emergency braking are not exposed in this slice; a route starts only when
its permission window covers its complete motion profile.

The surface slice passed 82 tests, including motion bounds, final stopping, denied movement,
clearance expiry/replacement, retained reservation overrun, invalid geometry,
no-route holds, and identical replay at all four rates with reversed input ordering.
Type checks, formatting, build, and both CLI demos passed.

## Browser debug view slice

`npm run dev` starts the React/Vite app at `http://127.0.0.1:5173/`. The app uses
React Three Fiber and Three.js to show the existing synthetic taxi case. A module
Web Worker owns a `DebugSimulationSession`; no renderer callback advances physics.
The renderer shows detached snapshots without logical extrapolation. Aircraft
selection, overlays, and camera state stay on the UI thread.

Implemented interactions:

- Run/pause, 0.1s and 1s single steps while paused, 1×/2×/5×/10× speed, and reset.
  The debug run stops and pauses at tick 600. Reset creates a fresh engine and
  restores the original seed, scheduled clearances, 1× speed, and paused state.
- Aircraft selection via list or model, with phase, wait reason, groundspeed,
  ENU coordinates, route cursor, active taxi clearance, and resource claim.
- Perspective/orbit, top-down, and selected-aircraft follow camera modes; route,
  node, and reservation overlays; active intersection ownership by aircraft color.
- A decision log with elapsed time, aircraft, reason/resource, selected-aircraft
  filtering, and JSON export. Exports are event diagnostics, not resumable saves.
- Responsive layout, keyboard-accessible controls and aircraft selection, WebGL
  fallback content, and worker failure messages. Browser tabs auto-pause when hidden.

Clock messages are parsed at the worker boundary. Invalid step counts, rates,
and unknown commands are rejected. The worker emits state after clock ticks or
control commands and idles snapshot delivery while paused. It caps host elapsed
time per pump at 250ms to apply backpressure after stalls: simulated wall-clock
progress can slow, but no logical ticks are skipped or enlarged. Domain commands
for live route/clearance injection are not yet exposed to the browser.

Renderer coordinates use `(x, y, z) = (east, up, -north)` and aircraft local forward
`-Z`; Y yaw is the negative of clockwise true heading. The original planning
convention was updated to avoid reflection. The 3D scene is lazily loaded separately
from the main UI. Its Three.js/Fiber bundle is approximately 960 kB minified
(256 kB gzip); Vite reports its standard large-chunk advisory. No rendering frame
rate target has yet been measured.

Validation: all 99 tests pass. The new tests cover clock message validation,
pause/step/reset, completion boundaries, replay at all rates, snapshot isolation,
and cardinal coordinate/heading mapping. `npm run check` separately type-checks
engine, browser, and worker targets, checks formatting, builds engine and web,
and runs the actual compiled worker with Node transport to verify startup,
stepping, invalid-command rejection, running clock, pause, and reset. The local
development page responds HTTP 200. Browser automation is unavailable in this
session (browser access host unavailable), so visual checks were deferred until
the fullscreen layout pass below.

There is no hosted deployment. `npm run build` writes static browser output to
`dist/web`; `npm run preview` serves that output at `http://127.0.0.1:4173/`.

## Fullscreen simulation layout

The browser UI now uses the entire viewport for the 3D scene, with a compact top
status bar, a left icon/text dock, and a persistent bottom playback bar. Panels
float over the scene instead of reserving permanent page columns. One panel is
open at a time; all start closed. Available panels:

- Traffic: live aircraft counts, movement states, and speed; selection opens the inspector.
- Aircraft: the selected aircraft's phase, clearance, route, speed, position, and wait reason.
- Resources: current intersection ownership and active/released reservation history.
- Timeline: decision history, selected-aircraft filter, and JSON export in a wider overlay.
- View: camera presets and route/reservation/node toggles.

Panel headings receive focus when opened, close buttons are labelled, dock toggles
expose expanded state, and keyboard focus returns to a surviving trigger when
closed. Escape closes panels in window mode. A separate, feature-detected browser
fullscreen control uses the Fullscreen API and handles rejected requests; the
viewport layout works without it. Chrome consumes the first Escape to leave browser
fullscreen, after which Escape can close an open panel. Layout changes do not send
engine commands; live snapshots continue updating whichever panel is open.

Validation: `npm run check` passes all 99 tests, type checks, formatting, engine/web
builds, and the bundled worker smoke check. The existing local server returned HTTP
200 and was reused without stopping it. Native Chrome verification confirmed the
rendered 3D scene in window and fullscreen modes, traffic-to-inspector selection,
live reservation ownership during playback, timeline opening, top-down camera
switching, Escape dismissal/fullscreen exit, and reset to paused tick zero. The
browser automation host remains unavailable, but native computer controls provided
desktop visual QA. Mobile layouts, every overlay toggle, and event downloading
have not yet been interactively verified.

## Curved taxi guidance and scenario selection

The engine now follows level straight segments and explicit circular arcs joined
with continuous tangent headings. `TaxiEdge.curve` records the center and turn
direction. Arc radius, height, endpoints, sample ordering/direction, analytic length,
and route join tangency are validated. Supported arcs sweep at most 180 degrees;
bare polyline bends, disconnected joins, slopes, and implicit sharp corners are
rejected. `TaxiPath` samples position, heading, edge cursor, and local radius by
distance along the actual centerline, replacing endpoint-to-endpoint interpolation.

Routing filters curves that are tighter than the aircraft's minimum turn radius.
Curved motion requires an explicit, finite positive modeled lateral acceleration
limit. Whole-route speed is capped by the slowest edge, aircraft limit, and
`sqrt(lateralAcceleration * minimumRadius)`. The existing rest-to-rest profile
supplies longitudinal acceleration and braking; this conservative slice also travels
straight segments at the route's curve-limited speed. Per-segment speed planning,
angular acceleration limits, alternate-route search around incompatible joins,
and general swept-footprint geometry checks remain pending. Routing costs are
free-flow edge travel-time estimates, not exact curved journey durations.

The original straight crossing remains the default and preserves its event timing.
The new `SYNTHETIC-CURVED-TAXI-01` fixture gives each aircraft a 242.8m route,
including a 40m-radius quarter circle after crossing the shared intersection.
Its fictional lateral acceleration cap of 0.8 m/s² limits speed to about 5.66 m/s.
SIM101 completes at tick 486 (48.6s); SIM202 starts at tick 487 and completes at
tick 963 (96.3s). Whole-route resource protection still requires both taxi clearance
and a retained reservation, released only after the final stopped destination.
The fixture is tested for nonoverlapping bounding circles covering both aircraft.
These tests do not establish collision freedom for arbitrary imported geometry.

The browser's View panel now selects between the straight and curved cases.
`LOAD_SCENARIO` is validated at the worker boundary and atomically creates a fresh
paused engine at 1×, with a new run ID. Reset preserves the selected case. Snapshot
metadata includes the scenario-specific duration (600 or 1200 ticks). The inspector
derives route endpoints/length from scenario data; the scene draws pavement and
centerlines from the same analytic edge definitions used by engine guidance.
Aircraft orientation follows each path tangent. The CLI equivalent is
`npm run demo:curves`.

Validation: all 116 tests pass, including clockwise/counterclockwise geometry,
heading wraparound, invalid arcs/joins, speed, braking, yaw-rate and lateral limits,
route feasibility, complete stopping, separation in the supplied fixture, replay
at all rates with reversed inputs, and scenario loading/reset/completion boundaries.
Engine/browser/worker type checks and production builds pass. The bundled-worker
smoke check now also loads and steps the curved case through its actual message
transport. The local preview responded HTTP 200 and the curved CLI completes.
Native browser verification was stopped by Computer Use because it could not
determine the current browser URL confidently enough to enforce policy. No further
UI automation was attempted; visual verification of the new curved scene and
scenario selector remains pending.

## Physical runway ownership and scoped crossing

The new `SYNTHETIC-RUNWAY-CROSSING-01` case begins one aircraft at a hold point
outside a fictional level rectangular runway. The runway's reciprocal `DEMO-01`
and `DEMO-19` directions share `DEMO-RWY-PROTECTED`; they cannot independently grant
conflicting claims. A scripted `RUNWAY-OP` booking begins at tick 1 and remains
active past its estimated tick-51 end until explicit release at tick 200.
It is a protected resource booking, not an animated arrival or departure.

At tick 10, the aircraft receives ground taxi permission and requests crossing.
It stays in `HOLD_SHORT` with `RUNWAY_CROSSING` as its wait reason. After booking
release at tick 200, the atomic resource grant covers both runway and crossing
zones. Runway authority then issues `RUNWAY_CROSS`, scoped to `DEMO-RWY` and
`CROSS-ENTRY`, and movement starts. Taxi permission, crossing intent, crossing
clearance, and reservations remain separate records/concerns.

Nose entry is logged at tick 274, while the aircraft center is still outside the
strip. `RUNWAY_VACATED` is logged at tick 355 only after its full modeled length
has crossed the far boundary. Reservations remain held conservatively until the
aircraft stops at its destination at tick 416. Both permissions become completed
and all allocations are released. The entire debug case lasts 600 ticks.

New engine interfaces:

- Optional `runways` reference configuration with physical strips, reciprocal
  directions, and named crossing definitions.
- `scheduleRunwayReservation(tick, request)` maps a runway direction to a retained
  physical resource booking. `scheduleResourceRelease(tick, request.id)` releases
  it. A booking does not authorize runway entry, landing, or takeoff.
- `scheduleRunwayCrossing(tick, { id, aircraftId, physicalRunwayId, entryNodeId,
validForTicks })` queues a scoped request. Its permission window begins at the
  requested tick, must cover the full movement before grant, and expires if not
  used. A new request is needed after expiry; request IDs cannot be reused.
- A `TaxiJourney.crossingId` explicitly binds its route to one crossing definition.
  Routes with runway nodes/zones still fail closed without matching configuration.

The crossing controller validates reciprocal threshold/heading mappings, unique
physical protection resources, hold/entry/exit references, crossing conflict links,
and declared crossing edges. Only straight, perpendicular, level crossing journeys
are accepted in this slice, preserving the interpretation of nose/tail boundary
events. Bare taxi routes or generic reservations cannot grant crossing authority.
The runtime checks action, aircraft, issuer, physical runway, entry scope, and
validity on every movement tick. Failed/missing/expired requests keep the aircraft
stopped. Mid-route revocation and contingency behavior are still unimplemented.
General runway protection polygons, approach sequencing, landing, lineup, takeoff,
wake/separation policy, and real-world airport data are also outside this slice.

The browser's third scenario shows a procedural runway, approximate painted hold
marker, and live runway protection. Aircraft inspection distinguishes taxi and
crossing permissions. Resources identify the physical strip, crossing claim,
and scripted booking; the timeline includes crossing request, clearance, entry,
and full-length vacating. `npm run demo:runway` provides the headless equivalent.
The original straight and curved taxi cases remain available and retain their
previous behavior.

Validation: all 143 tests pass, covering reciprocal contention, retained booking
overrun, blocked crossing, separate permission requirements, scope/expiry/action
checks, malformed topology/geometry rejection, no partial crossing claims,
nose/tail boundary events, final release, and deterministic replay at 1×/2×/5×/10×
with reordered source data. The production worker smoke check also loads and steps
this case through message transport. Browser visual verification of the new runway
case remains pending; earlier browser automation ended on a URL-policy confidence
failure, and no further UI actions were attempted for this slice.

## Interactive crossing requests

`SYNTHETIC-MANUAL-CROSSING-01` adds a fourth, 120-second debug case. It keeps the
scripted ground permission at tick 10 and runway booking release at tick 200, but
does not schedule an automatic crossing request. The aircraft remains stopped
until the user requests crossing through the Aircraft panel.

`REQUEST_CROSSING { aircraftId }` is validated in the worker's debug session.
The session derives physical runway and entry scope from the selected aircraft's
configured journey; the UI cannot supply arbitrary permission or resource fields.
Accepted requests are scheduled for the next integer tick, use a 600-tick validity
window, and enter the same runway coordinator/atomic arbiter flow as scripted
requests. Clicking while paused neither advances time nor issues a clearance.
Duplicate requests, unknown aircraft, requests in scripted scenarios, already
moving/completed crossings, and requests too late to finish within the debug
duration are rejected. Reset and scenario changes clear queued requests and
restore deterministic request numbering.

`DebugSnapshot.crossingRequests` contains detached scheduled/pending requests with
their nominated runway, entry, request tick, and expiry tick. The inspector uses
this authoritative queue to disable repeated requests and show current status,
including a reminder to run or step while paused. Issued crossing authority still
appears separately in the clearance records. The three original scripted cases
keep their previous behavior. Repeatability of interactive runs requires the same
commands at the same simulation ticks; seed alone cannot reproduce user actions.
Saving/replaying an interactive command stream is not yet implemented.

Validation: all 157 tests pass, including manual holds without a request, queued
requests while paused, duplicate-click rejection, explicit scope, grant after
release, requests after release, invalid inputs, insufficient remaining time,
reset isolation, detached queue snapshots, and identical tick-stamped command
replay at all rates. Type checks, formatting, engine/web builds, and the production
worker smoke check pass. The smoke check now exercises all four scenario loads,
manual request/duplicate handling, pending status, and queue reset using the actual
bundled worker. Browser click-through verification remains pending; no UI automation
was attempted after the earlier URL-confidence policy interruption.

## Isolated arrival, landing, and runway exit

The fifth debug case, `SYNTHETIC-ARRIVAL-01`, flies a synthetic narrowbody from
about 172m ENU altitude onto a 3,000m × 45m synthetic runway, rolls out, follows a
60m-radius exit curve, and stops beyond the protected strip. Select **Arrival / landing / runway
exit** in View, or run `npm run demo:arrival`. It is an initial arrival slice, not
the completed arrival-to-stand milestone.

`ArrivalController` joins the engine's existing atomic resource batch. It requests
retained physical-runway protection before final approach. `RunwayCoordinator`
issues `LAND` only against an active retained grant and an airborne approach state;
the aircraft checks the landing action, physical resource, assigned direction,
issuer, validity window, and live reservation throughout movement. The controller
uses guarded approach/final/flare/rollout/exit/taxi-in transitions. Longitudinal
braking is analytic and the exit path uses the existing tangent-continuous line/arc
guidance. It validates rollout distance, curve capability, stopping distance,
clear exit destination, and explicit modeled performance values.

Timing in the supplied fixture: final/landing permission at tick 1, flare at 446,
touchdown at 466, runway exit at 912, full footprint clear at 1079, and final stop
at 1318. A bounding circle covering aircraft length and span must clear the runway
width before `RUNWAY_VACATED` is emitted. Protection remains held conservatively
until the final stop, with competing reciprocal bookings granted no earlier than
the following tick. Landing permission is then completed and reservations released.
The aircraft finishes in `TAXI_IN` at zero speed with `ROUTE_UNAVAILABLE`, awaiting
the unimplemented stand-route handoff. Its exit maneuver is part of the modeled
landing operation; no further taxi motion occurs without a future ground handoff.

The arrival speed now comes directly from the aircraft type's modeled approach
speed, removing the previous independent 20 m/s override. The illustrative profile
uses 140 kt (72.02 m/s), 39.5m length, 35.8m span, 1.5 m/s² rollout braking, and
5 m/s (9.7 kt) exit speed. Rollout is about 1,720.7m after a touchdown point 350m
past the threshold. Ground turning and stopping limits remain enforced. The
fixture runs for 180 simulated seconds, and exit geometry is derived from the
performance profile rather than fixed coordinates from the old slow fixture.

140 kt was selected as a representative scale within the FAA's Category C speed
band, not from a specific aircraft's VREF or landing-distance table. The
[FAA AIM approach-category discussion](https://www.faa.gov/air_traffic/publications/atpubs/aim_html/chap5_section_4.html)
defines that band as 121 kt or more and less than 141 kt. This model has no
atmospheric IAS/TAS conversion; its zero-wind horizontal airspeed equals ground
speed. No manufacturer performance or certification claim is implied.

If the initial grant is denied, the aircraft retains approach speed, climbs at
6 m/s straight for 20 seconds, then follows a separate analytic climbing
half-circle at 20 degrees of bank and exits at tick 834. The turn radius is
derived from speed and bank via `v² / (g tan(bank))`, about 1,453m here, replacing
the old fixed 120m turn. Initial standoff must accommodate the straight segment,
turn radius, and aircraft footprint. The fixture keeps this path outside the
runway rectangle and does not reset aircraft position. Test it with
`npm run demo:arrival -- --blocked`. There is no later retry/resequencing or
mid-final revocation model yet. The blocked branch is a CLI/test variation, not
a separate selectable browser scenario.

This is an isolated geometry/performance demonstration. It does not model
real aircraft aerodynamics, stall envelopes, ILS/STAR procedures, wake separation,
wind, full airspace traffic, or real-world runway performance. Approach height uses
a constant three-degree descent followed by a two-second quadratic flare continuous
in height and vertical speed, reaching zero vertical speed at touchdown. Ground
track uses the aircraft type's constant approach speed. Go-around climb and bank
are commanded directly; thrust response, pitch dynamics, and bank-entry transients
are not modeled. Simultaneous surface journeys are rejected until exit-zone
coordination is implemented. Surface traffic integration, general swept-volume
checks, stand allocation, and an arrival-to-stand acceptance test remain pending.

The browser overview camera and terrain now accommodate the full approach/runway
extent, and the aircraft mesh scales to the configured airframe length and span.
Horizontal speed displays use knots, while the engine retains SI units. Phase labels support flight
states, inspection distinguishes landing from taxi permission, vertical speed and
ENU altitude are shown, and the exit route is labelled as planned while airborne.
Tests cover normal completion, full runway protection, landing scope/expiry/action,
competing reciprocal bookings, blocked go-around without touchdown, position/speed
bounds, the three-degree descent and flare, bank-derived go-around turns, invalid
plans, session reset, and identical replay at all rates for both branches. All 182
tests, type checks, formatting, builds, and the actual bundled-worker smoke check
pass. The worker smoke check loads and steps all five scenarios. New arrival visuals
remain pending browser verification after the prior UI automation limitation.

## Follow camera and visual motion correction

The previous follow camera eased toward independently snapping aircraft poses and
disabled orbit controls while following. This made the aircraft jump relative to
the camera at each worker snapshot and prevented rotation. The renderer now keeps
a bounded snapshot buffer and interpolates known poses with a 120ms display delay.
Aircraft meshes and the follow camera consume the exact same pose sample each
render frame. Camera tracking translates the camera and orbit target together,
preserving the user's rotation and zoom instead of repeatedly imposing a fixed
camera offset. Drag and wheel controls remain enabled; panning is disabled while
following so the orbit stays centered on the selected aircraft.

The buffer never extrapolates past a received pose. Pause, step, reset, scenario,
and speed changes show the authoritative pose immediately and clear the visual
history. Data panels and engine events remain authoritative and have no display
delay; interpolation does not advance or modify simulation state.

Regression checks exercise received-pose bounds, heading wrap, delayed packets,
control/reset transitions, actual Three.js orbit rotation/zoom, and centered
projection against real worker-session pumps at all four playback rates. The suite
now contains 190 tests. Browser interaction was stopped by automatic approval
review because it could not determine Chrome's current URL with enough confidence
to enforce policy, so visual verification remains pending.

## Next implementation slice

Complete scenario/mobile and remaining control QA. The next operational slice is
a synthetic turnaround and departure from the occupied stand, including pushback
protection. Acquire and validate dated SEA geometry separately before labeling any
route authentic. Multi-aircraft arrival sequencing is covered in the last section.

## Synthetic arrival to stand

A sixth scenario, **Arrival to stand** (`SYNTHETIC-ARRIVAL-STAND-01`), extends the
existing 140 kt arrival through a stopped ground handoff, taxi-in, a stopped ramp
handoff, stand lead-in, and parking. The fifth arrival/runway-exit case remains
available unchanged. Run `npm run demo:stand`, or select the sixth case in View.
The scenario horizon is 3,600 ticks (six simulated minutes).

`ArrivalGroundController` adopts the existing aircraft only after it stops clear
of the runway with no active landing permissions or runway claims. It uses the
existing taxi graph, tangent-continuous line/arc paths, acceleration/braking
profiles, and shared atomic resource batch. Ground taxi requires a scoped
`GROUND / TAXI` clearance. The aircraft stops at its `RAMP_BOUNDARY` before
receiving a distinct `RAMP / RAMP_MOVE` clearance for the stand lead-in. The ramp
leg is capped at 2 m/s (3.9 kt). Every moving tick checks the action, issuer,
aircraft, route, destination, validity window, assigned stand, and retained claims.

The ground and ramp paths must remain entirely to the side of every configured
runway with full bounding-footprint clearance. This conservative half-plane check
can reject otherwise safe routes around runway ends; arbitrary runway-crossing
taxi-in plans are not supported. Construction also checks connected handoff
positions/headings, stand wingspan fit, final parking heading, resource kinds,
controller domains, and turning limits.

The taxi lane, ramp lane, and stand clearance zone are acquired together. If any
is busy, the aircraft remains stopped beyond the runway with no partial claims
and retries at each tick. A busy stand reports `STAND_UNAVAILABLE`; a blocked lane
reports `TAXI_SEGMENT_BUSY`. Runway protection has already been released, so another
runway operation can proceed while the arrival waits. This slice conservatively
keeps both movement lanes protected until parking.

Normal timing: ground handoff at tick 1319, taxi permission/start at 1349, stopped
ramp handoff at 1862, ramp permission/start at 1892, and parking at 2410. The final
aircraft is `AT_STAND / PARKED`, stopped and aligned at DEMO-A1. Both controller
clearances are completed and the active route is cleared. `releaseResources`
validates a selected release before mutation so that movement lanes can be freed
while the stand remains explicitly reserved beyond its estimated end. An occupied
stand is not released by a timer.

`npm run demo:stand -- --stand-busy` holds the stand until tick 1800; the arrival
then completes at tick 2861. The scripted occupier is a logical booking, not an
animated second aircraft. The normal browser case starts with a free stand. The
runway-denied go-around still exits without issuing ground/ramp permissions or
claiming a stand.

The browser adds a synthetic apron, marked stand, terminal block, ramp boundary,
assignment/permission fields, and independent runway/stand occupancy displays.
The full suite has 227 tests, including permission tampering, busy stand/lane
retry, no teleporting, heading/position validation, stand retention, lane reuse,
reset isolation, and replay at all rates. The bundled-worker check completes the
sixth scenario through parking and verifies reset. Browser visual checks for these
additions remain pending; prior Computer Use attempts were blocked by URL-confidence
policy enforcement. No further browser interaction was attempted in this slice.

This is one isolated arrival and one fixed synthetic stand. Stand selection among
multiple gates, nearby moving surface traffic, pushback, service/turnaround timing,
and real KSEA geometry are not implemented by this slice.

## Synthetic turnaround and pushback slice

The seventh browser case, **Arrival / turnaround / pushback**, extends the existing
arrival-to-stand controller without changing the six earlier fixtures. It runs a
validated, acyclic task dependency graph with stable task/event ordering. Independent
tasks overlap; boarding waits for passenger unloading, cabin cleaning, fuel servicing,
and catering. Every task is required. Durations are intentionally compressed fictional
values; service fleets and shared tug availability are not modeled.

After readiness and a ramp handoff delay, the controller atomically requests the
pushback corridor and affected taxi/ramp lanes. The occupied stand retains its prior
reservation. Denial leaves the aircraft parked with `PUSHBACK_BLOCKED`, issues no
pushback permission, and retries without partial claims. `--corridor-busy` in
`npm run demo:turnaround` schedules a logical blocker after parking; release at
450.0s allows pushback to complete at 556.7s.

Pushback requires a separate scoped `PUSHBACK` clearance from ramp control. A
stand-specific template reverses along straight segments and a 60m-radius arc;
aircraft heading stays opposite path travel. Speed, acceleration, braking and turn
limits are validated. The full aircraft envelope must stay outside runway protection
and finish outside the synthetic stand clearance circle. Tug connection checks and
disconnection use explicit delays. A small tug mesh follows the nose while connected.

Normal timing: park at tick 2410, services start at 2411, ready at 3011, pushback
permission/tug connection at 3041, reverse motion starts at 3061, stopped at 4078,
and tug disconnection/stand release at 4108. The final aircraft is `RAMP_OUT / SURFACE`,
stopped at `PUSHBACK-END`, awaiting future taxi-out clearance. The stand is reusable;
the occupied pushback corridor and both movement lanes remain explicitly reserved
beyond their estimates until a future taxi-out handoff moves the aircraft clear.

The Aircraft panel shows task progress, pushback permission and tug state. Resources
shows stand and corridor ownership. The HUD now checks the physical runway resource
specifically, so a stand/lane reservation no longer labels the runway as occupied.
The suite passes 276 tests, including dependency validation, blocked corridor/lane
holds, reverse pose continuity, clearance/claim guards, delayed prerequisites, stand
reuse, retained endpoint protection, rate-independent replay, and reset isolation.
The production-worker check compares full turnaround/pushback state against the
headless engine and verifies reset.

Desktop Chrome QA on 2026-11-29 succeeded after retrying Computer Use: reset, 10×
playback, pause and fixed stepping, arrival ground/stand rendering, 0/7 → 6/7 → 7/7
service progress, connected tug and reverse path, follow-camera orbit, stopped tug
disconnection, stand release, retained corridor, and completion timeline were observed.
The browser showed the final `RAMP_OUT` state at 410.8s with zero speed. A misleading
reservation-history release label was corrected to “Retained pending taxi-out.”
Mobile and remaining overlay/export/crossing interaction checks remain pending.

This advances M3 through turnaround and pushback only. Taxi-out, runway lineup,
takeoff/climb, full departure completion, nearby moving traffic, and real KSEA
geometry remain unimplemented.

## Outbound ramp and taxi-to-hold slice

The eighth scenario, **Arrival to departure hold**, extends the seventh through
forward ramp movement, a stopped transfer to ground control, and taxi-out to
`OUT-HOLD`, 80m west of the runway centerline. The route uses level straight segments
and tangent 60m-radius arcs; the entire modeled aircraft footprint stays outside
runway protection. The selected departure direction is fictional DEMO-01. The older
arrival and pushback-only cases preserve their prior behavior.

`ResourceRequest.continuesRequestId` permits an explicit movement handoff to acquire
distinct additional resources alongside an existing active, explicitly retained
bundle for the same aircraft. Only the nominated parent bundle is exempt from
conflict checking. Independent same-aircraft requests, siblings, other aircraft,
future/expired/released parents, and timed parents do not receive that exemption.
The acquisition stays atomic and retains normal arbitration ordering. Reservations
record the parent request ID; permission remains separate from resource ownership.

`DepartureGroundController` requests all outbound ramp/taxi/hold resources while
keeping the three inherited pushback claims. A busy outbound lane produces one
`TAXI_SEGMENT_BUSY` hold notification, no partial claims, no movement, and automatic
retry. A grant issues only ramp-scoped `RAMP_MOVE` permission. The aircraft stops
at the ramp boundary and waits for a separate ground-scoped `TAXI` clearance.

After a nominated ground waypoint, the controller releases the inherited pushback
bundle and outbound ramp lane together. Validation requires every remaining ground
edge to stay outside the conservative bounds of all inherited/ramp geometry, expanded
by the lane half-width and aircraft bounding-circle radius. Full-circle bounds for
arcs intentionally overestimate the area; the runtime also checks the current full
footprint before release. This prevents both early release and reentry into released
ramp protection. The outbound taxi lane and hold remain retained at the final stop
until a future runway controller moves the aircraft clear.

Normal milestones: outbound ramp handoff at 410.9s, ramp motion at 413.9s, stopped
ground handoff at 501.3s, ground motion at 504.3s, full ramp clearance/release at
541.4s, and `HOLD_SHORT / SURFACE` at 595.3s. The final aircraft has zero speed,
wait reason `RUNWAY_SLOT`, and no active clearance or route. It has no runway entry,
lineup, crossing, or takeoff permission. The runway can be occupied by a separate
booking without preventing taxi to this safe hold.

`npm run demo:taxi-out -- --lane-busy` reserves the outbound taxi lane after pushback
starts, releases it at 600.0s, and reaches the hold at 781.4s. It is a logical blocker,
not animated traffic. The browser uses the free-lane case and a 9000-tick duration.
The inspector now shows outbound permission status separately from completed inbound
clearances, and resource history explains ramp release versus retained hold occupancy.

All 330 tests and the bundled-worker checks pass, including continuation ownership
and atomicity, busy-lane retry, retained protection through handoffs, full clearance
before ramp reuse, forward pose continuity, clearance tampering, runway denial,
rate-independent replay, and scenario reset. Browser QA for the eighth case is
pending: the 2026-11-30 attempt failed because the Computer Use native pipe was
unavailable (system cannot find the file), including after resetting the tool session
and retrying. This is a different blocker from the earlier URL-confidence failure.
This eighth case stops at the runway hold. The ninth case below completes departure.

## Runway lineup, takeoff and climb-out slice

The ninth browser scenario, **Full arrival / turnaround / departure**, extends
the same aircraft continuously from approach through world exit. `DepartureController`
waits for the protected outbound hold, requests the shared physical runway resource,
and retains the inherited taxi lane and hold during a tangent 60m-radius lineup.
Runway authority issues a scoped `LINE_UP` clearance only after the resource grant.
The aircraft stops on the centerline, releases the ground claims, and waits five
seconds for a separate scoped `TAKEOFF` clearance. Lineup authority never permits
a takeoff roll. A busy runway keeps the aircraft stopped outside and retries.

Configuration validates the hold/entry connection, runway direction and alignment,
path tangency and turn limits, aircraft compatibility, positive performance and
handoff values, full clearance of inherited ground envelopes, and sufficient
remaining runway for the modeled takeoff. The entire remaining departure path is
proved clear of the released ground lanes. Movement checks clearance issuer,
action, aircraft, physical runway, direction, entry, validity interval, phase,
flight mode, and retained protection before changing pose. Controller request IDs
are reserved from generic booking commands.

The still-air takeoff accelerates at 2 m/s² to a configured 145 kt liftoff speed.
Rotation progresses over three seconds. Height and vertical speed start continuously
at liftoff, ramping to a 6 m/s climb over six seconds; horizontal climb speed remains
constant. The runway claim remains active until the aircraft's bounding-circle
footprint passes the departure end. Exit occurs 2,000m beyond that end, at about
226.5m above the fictional level runway. These are scenario approximations, not
manufacturer performance or a published KSEA departure procedure.

Normal milestones: lineup permission/start at 598.4s, lineup stop/ground release at
630.5s, takeoff permission/roll at 635.5s, liftoff at 672.8s, full runway clearance
at 687.1s, and `EXITED` at 713.6s. No active reservations or clearances remain.
`npm run demo:departure -- --runway-busy` holds for a reciprocal-direction booking
until 700.0s and exits at 815.2s. `-- --hold-takeoff` leaves the aircraft stopped
on the centerline with retained runway protection beyond the estimated end.

Aircraft inspection distinguishes line-up and takeoff authority, movement and wait
states, and departure completion. Resource history describes ground and runway
release conditions, and the timeline labels each departure transition. The older
eight scenarios retain their previous behavior.

All 387 tests pass. New coverage includes full lifecycle continuity and motion
limits, both-direction runway denial, permission and claim tampering, retained
occupancy beyond estimates, safe lane/runway reuse, no departure after a go-around,
identical replay at all four rates, invalid configurations, and worker-session reset.
The built-worker check compares intermediate lineup, takeoff and climb states as
well as final departure state against the headless engine, then verifies reset.
All TypeScript, formatting and production build checks pass.

Browser visual QA for taxi-out and departure remains pending. On 2026-11-30 a fresh
Computer Use attempt again failed to connect to the native pipe (system cannot find
the file). Automated worker checks do not replace that visual verification.
The synthetic single-aircraft lifecycle is complete; real geometry, multiple moving
arrivals/departures, and the broader M0/M1/M4 gates remain unfinished.

## Multiple flights and staggered arrivals slice

The tenth browser scenario, **Three flights / shared runway**
(`SYNTHETIC-TRAFFIC-01`), runs three complete lifecycles at once. The engine now
holds a list of `Flight` objects, each with its own arrival, ground, turnaround, and
departure controllers, instead of one of each. All flights share one
`ResourceArbiter`. Flights are processed in entry-tick order, then by aircraft ID,
so the order in the configuration does not affect the result. The earlier
single-flight configuration still works and gives the same results.

A sequenced arrival enters at its scheduled tick if the approach fix is free. It
then requests the runway and the runway exit hold together. A refusal is recorded
with `RUNWAY_SLOT` or `RUNWAY_EXIT_OCCUPIED`, and the aircraft flies a holding lap
before asking again. Single arrivals without sequencing still go around on refusal.
See the flight path section of the world model for what each zone protects.

Milestones:

| Event             | SIM101 (DEMO-A1) | SIM202 (DEMO-A2) | SIM303 (DEMO-A1) |
| ----------------- | ---------------- | ---------------- | ---------------- |
| Entered           | 0.1s             | 75.0s            | 420.0s           |
| Landing permitted | 0.2s             | 348.7s           | 830.5s           |
| Touchdown         | 116.1s           | 464.6s           | 946.4s           |
| Parked            | 310.5s           | 741.1s           | 1187.7s          |
| Takeoff permitted | 705.0s           | 1175.6s          | 1582.2s          |
| Exited            | 783.1s           | 1253.7s          | 1660.3s          |

`assertTrafficCompatible` rejects combinations the model cannot keep apart, such as
duplicate aircraft, mixed landing directions, unsequenced arrivals, too little
spacing, or one stand mapped to different zones. `tests/traffic.test.ts` checks
pairwise separation, single runway occupancy, exclusive stands and resources, stand
reuse, entry delay, and identical replay at all four rates with reordered flights.
`tests/presentation.test.ts` covers camera framing and flight labels.

The browser opens on this scenario. The interface now has a scenario selector in the
header, camera buttons over the scene, callsign tags, one color per aircraft, a
progress strip per flight, a resource board naming each holder, and timeline filters.
The timeline hides resource bookings by default; the JSON export still contains
every event. Space runs or pauses and F follows the selected aircraft.

Visual checks on 2026-12-18 used headless Chrome screenshots with software rendering:
the traffic case from entry to pushback, straight taxi, manual crossing, the
departure case through takeoff roll and exit, and a 390×844 window. Continuous
playback, fullscreen, overlay toggles, event downloading, and the other scenarios
were not rechecked after the redesign.

Limits of this slice:

- All arrivals use one landing direction, one fix, and one holding level.
- Stands are fixed per flight in the scenario, and every flight starts as an arrival.
- Taxi lanes are reserved as whole lanes, so aircraft wait longer than they need to.
- A go-around still leaves the world rather than rejoining the sequence.
- Spacing is a modeled distance, not a wake or regulatory separation standard.

## Daylight scene and aircraft detail

The browser view now has a daytime sky with clouds and a mountain skyline, grass,
farmland, woods and a shoreline, trees, and airport buildings. The runway carries
numbers and landing markings. All of it is procedural and display-only: no engine
code, scenario, or timing changed, and none of it represents Sea-Tac.

Aircraft have wheeled landing gear that rolls with the drawn distance, including
backward during pushback. `gearDown` in `presentation.ts` decides when it is extended
from phase and height. Aircraft color now appears on the tail, engines, winglets, and
stripe instead of the whole wing. `StandView.tsx` moves the jet bridge and service
vehicles according to the active turnaround tasks.

`scenery-layout.ts` places trees and buildings from a fixed seed.
`tests/scenery.test.ts` checks in all ten scenarios that they stay clear of taxi
centerlines and runways, and that gear is down whenever an aircraft is near the ground.

On 2026-12-19 the view ran at 76 to 132 frames per second at 1920×1080 on an
integrated AMD Radeon 860M, with the frame cap off. Other hardware was not measured.
