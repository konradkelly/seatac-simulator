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

M0 remains incomplete: lint rules, a phase transition table with guards, serialized
command validation, airport-data schema/validator, worker transport, and the minimal
R3F scene still need implementation. CI is configured, but cannot run remotely until
this directory is placed in a GitHub repository.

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
request ID, then times out overdue waiters and arbitrates requests, then emits
generic scheduled timeline events. A waiter can receive a grant on its deadline;
it times out on the following tick. Waiting is logged once per request, with a
blocking reservation ID; grants, releases, expiry, and timeout are also logged.
This slice uses participant IDs without spawning aircraft entities. Clearances
and routes remain empty, and resource reservations never confer movement permission.

Expiry here only frees a logical booking. When motion is implemented, physical
occupancy must remain protected until the full aircraft footprint has vacated,
even if the planned booking expires. Geometry-based occupancy is still pending.

Validation: 54 tests pass, including varied conflict request ordering, repeated
allocation/expiry cycles, all-or-nothing denial, future interval boundaries,
automatic retry, bounded waiting, detached state, and identical state/event logs
at 1×, 2×, 5×, and 10× with reversed request submission. Type checks, formatting,
build, and the updated CLI demo also pass.

## Next implementation slice

Add guarded aircraft transitions and a small synthetic taxi graph with ground
motion. Keep route selection, resource claims, clearance authorization, and
footprint occupancy separate. Then build the first approach-to-stand vertical slice.
Acquire and validate dated SEA geometry separately before labeling any route authentic.
