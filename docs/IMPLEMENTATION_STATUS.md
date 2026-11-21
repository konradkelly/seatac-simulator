# Implementation status

Updated 2026-11-21.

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
- The suggested ENU-to-Three mapping reflects handedness. Verify model forward axis,
  heading sign, and camera orientation before accepting a renderer adapter.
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

M0 remains incomplete: lint rules, a full lifecycle transition table with guards, serialized
command validation, airport-data schema/validator, worker transport, and the minimal
R3F scene still need implementation. CI is configured for GitHub pushes and pull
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

All 82 tests pass, including motion bounds, final stopping, denied movement,
clearance expiry/replacement, retained reservation overrun, invalid geometry,
no-route holds, and identical replay at all four rates with reversed input ordering.
Type checks, formatting, build, and both CLI demos pass.

## Next implementation slice

Connect the engine to a worker-backed debug scene so the current motion, holds,
routes, and reservations can be inspected visually. Continue the arrival-to-stand
slice with flight/runway guards and curved surface guidance after that. Acquire
and validate dated SEA geometry separately before labeling any route authentic.
