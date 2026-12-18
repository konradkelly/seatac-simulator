import type {
  ConflictZone,
  ConflictZoneKind,
  DomainEvent,
  EnuPointM,
  WorldState,
} from '../../../src/contracts.js';
import { ArrivalController, goAroundRadiusM } from './arrival.js';
import type { ArrivalConfiguration } from './arrival.js';
import { ArrivalGroundController } from './arrival-ground.js';
import type { ArrivalGroundConfiguration } from './arrival-ground.js';
import { TurnaroundPushbackController } from './turnaround-pushback.js';
import type { TurnaroundPushbackConfiguration } from './turnaround-pushback.js';
import { DepartureGroundController } from './departure-ground.js';
import type { DepartureGroundConfiguration } from './departure-ground.js';
import { DepartureController } from './departure.js';
import type { DepartureConfiguration } from './departure.js';
import type {
  ResourceArbiter,
  ResourceDecision,
  ResourceRequest,
} from './resources.js';
import { compareIds } from './resources.js';
import type { RunwayConfiguration, RunwayCoordinator } from './runway.js';
import type { SurfaceScenario } from './surface.js';
import { distance } from './taxi-path.js';

type Emit = (event: Omit<DomainEvent, 'id' | 'tick' | 'sequence'>) => void;

/** Modeled demo spacing between sequenced flights; not an operational separation standard. */
export const MIN_AIRBORNE_SPACING_M = 1000;

/** One aircraft's lifecycle. Later stages are optional, but each needs every earlier stage. */
export interface FlightConfiguration {
  arrival: ArrivalConfiguration;
  arrivalGround?: ArrivalGroundConfiguration;
  turnaroundPushback?: TurnaroundPushbackConfiguration;
  departureGround?: DepartureGroundConfiguration;
  departure?: DepartureConfiguration;
}

/** Scenario input: one flight's stages inline, or a list of sequenced flights, never both. */
export interface FlightScenario extends Partial<FlightConfiguration> {
  flights?: readonly FlightConfiguration[];
}

interface FlightSurroundings {
  conflictZones?: readonly ConflictZone[];
  surface?: SurfaceScenario;
  runways?: RunwayConfiguration;
}

interface StageController {
  ownsRequest(id: string): boolean;
  prepare(world: WorldState, emit: Emit): ResourceRequest[];
  accept(world: WorldState, decision: ResourceDecision, emit: Emit): void;
  move(world: WorldState, arbiter: ResourceArbiter, emit: Emit): void;
}

/** Every configured flight, whichever form the scenario uses. */
export function getFlights(
  scenario: FlightScenario,
): readonly FlightConfiguration[] {
  if (scenario.flights) return scenario.flights;
  return scenario.arrival ? [{ ...scenario, arrival: scenario.arrival }] : [];
}

/** The ordered stage controllers for a single aircraft. */
export class Flight {
  private readonly aircraftId: string;
  private readonly stages: readonly StageController[];

  constructor(
    config: FlightConfiguration,
    surroundings: FlightSurroundings,
    runway: RunwayCoordinator,
    world: WorldState,
  ) {
    const { arrival, arrivalGround, turnaroundPushback } = config;
    const { departureGround, departure } = config;
    const { surface, runways } = surroundings;
    const zones = surroundings.conflictZones ?? [];
    this.aircraftId = arrival.aircraftId;
    const stages: StageController[] = [
      new ArrivalController(arrival, runway, world),
    ];
    if (arrivalGround) {
      if (!surface || !runways)
        throw new Error(
          'Arrival ground handoff needs an arrival, surface graph, and runways',
        );
      const strips = runways.physicalRunways;
      stages.push(
        new ArrivalGroundController(
          arrivalGround,
          arrival,
          surface,
          zones,
          strips,
        ),
      );
      if (turnaroundPushback) {
        stages.push(
          new TurnaroundPushbackController(
            turnaroundPushback,
            arrival,
            arrivalGround,
            surface,
            zones,
            strips,
          ),
        );
        if (departureGround) {
          stages.push(
            new DepartureGroundController(
              departureGround,
              arrival,
              turnaroundPushback,
              surface,
              zones,
              runways,
            ),
          );
          if (departure)
            stages.push(
              new DepartureController(
                departure,
                arrival,
                departureGround,
                surface,
                zones,
                runway,
              ),
            );
        }
      }
    }
    this.stages = stages;
  }

  /** Later stages act on an aircraft record, which exists only after airspace entry. */
  private active(world: WorldState): readonly StageController[] {
    return Object.hasOwn(world.aircraft, this.aircraftId)
      ? this.stages
      : this.stages.slice(0, 1);
  }
  ownsRequest(id: string): boolean {
    return this.stages.some((stage) => stage.ownsRequest(id));
  }
  prepare(world: WorldState, emit: Emit): ResourceRequest[] {
    return this.active(world).flatMap((stage) => stage.prepare(world, emit));
  }
  accept(world: WorldState, decision: ResourceDecision, emit: Emit): void {
    const stage = this.stages.find((item) =>
      item.ownsRequest(decision.requestId),
    );
    if (!stage) throw new Error('Resource decision belongs to another flight');
    stage.accept(world, decision, emit);
  }
  move(world: WorldState, arbiter: ResourceArbiter, emit: Emit): void {
    for (const stage of this.active(world)) stage.move(world, arbiter, emit);
  }
}

/** Build controllers in a stable order, independent of how the scenario lists its flights. */
export function createFlights(
  scenario: FlightScenario & FlightSurroundings,
  runway: RunwayCoordinator | undefined,
  world: WorldState,
): Flight[] {
  if (
    scenario.flights &&
    (scenario.arrival ||
      scenario.arrivalGround ||
      scenario.turnaroundPushback ||
      scenario.departureGround ||
      scenario.departure)
  )
    throw new Error('Configure either one inline flight or a flight list');
  for (const flight of scenario.flights ?? [scenario]) {
    if (flight.arrivalGround && !flight.arrival)
      throw new Error(
        'Arrival ground handoff needs an arrival, surface graph, and runways',
      );
    if (flight.turnaroundPushback && !flight.arrivalGround)
      throw new Error(
        'Turnaround/pushback requires an arrival-to-stand handoff',
      );
    if (flight.departureGround && !flight.turnaroundPushback)
      throw new Error('Departure ground handoff requires turnaround/pushback');
    if (flight.departure && !flight.departureGround)
      throw new Error(
        'Runway departure requires a protected departure ground handoff',
      );
  }
  const flights = getFlights(scenario);
  if (!flights.length) return [];
  if (!runway) throw new Error('Arrival needs runway configuration');
  if (scenario.surface?.journeys.length)
    throw new Error(
      'Arrival slice currently requires isolated surface traffic',
    );
  assertTrafficCompatible(flights, scenario.conflictZones ?? [], runway);
  return [...flights]
    .sort(
      (a, b) =>
        (a.arrival.sequencing?.entryTick ?? 0) -
          (b.arrival.sequencing?.entryTick ?? 0) ||
        compareIds(a.arrival.aircraftId, b.arrival.aircraftId),
    )
    .map((flight) => new Flight(flight, scenario, runway, world));
}

/** Fail closed on layouts where flights could meet outside a shared reservation. */
function assertTrafficCompatible(
  flights: readonly FlightConfiguration[],
  zones: readonly ConflictZone[],
  runway: RunwayCoordinator,
): void {
  const kinds = new Map(zones.map((zone) => [zone.id, zone.kind]));
  const requireKind = (id: string, kind: ConflictZoneKind) => {
    if (kinds.get(id) !== kind)
      throw new Error(`Arrival sequencing needs a ${kind} zone: ${id}`);
  };
  for (const { arrival } of flights)
    if (arrival.sequencing) {
      requireKind(arrival.sequencing.approachZoneId, 'APPROACH_FIX');
      requireKind(arrival.sequencing.exitHoldZoneId, 'RUNWAY_EXIT_HOLD');
    }
  if (flights.length < 2) return;

  if (
    new Set(flights.map((item) => item.arrival.aircraftId)).size !==
    flights.length
  )
    throw new Error('Flights need unique aircraft IDs');
  const lead = flights[0]!.arrival;
  const exitEnd = (edges: typeof lead.exitEdges) =>
    edges.at(-1)!.centerline.at(-1)!;
  const patternRadiusM = Math.max(
    ...flights.map((item) => goAroundRadiusM(item.arrival)),
  );
  const standZones = new Map<string, string>();
  for (const { arrival, arrivalGround } of flights) {
    const sequencing = arrival.sequencing;
    if (!sequencing || !lead.sequencing)
      throw new Error('Multiple flights require arrival sequencing');
    if (
      arrival.runwayDirectionId !== lead.runwayDirectionId ||
      sequencing.approachZoneId !== lead.sequencing.approachZoneId ||
      sequencing.exitHoldZoneId !== lead.sequencing.exitHoldZoneId ||
      distance(arrival.approachStart, lead.approachStart) > 1e-6 ||
      distance(exitEnd(arrival.exitEdges), exitEnd(lead.exitEdges)) > 1e-6
    )
      throw new Error(
        'Sequenced arrivals must share one runway direction, approach fix, and exit hold',
      );
    // A follower can turn up to one pattern radius beyond the fix as soon as it enters.
    if (
      goAroundRadiusM(arrival) + sequencing.separationM <
      patternRadiusM + MIN_AIRBORNE_SPACING_M
    )
      throw new Error('Arrival spacing is below the modeled minimum');
    if (arrivalGround) {
      const { id, clearanceZoneId } = arrivalGround.stand;
      if ((standZones.get(id) ?? clearanceZoneId) !== clearanceZoneId)
        throw new Error('A shared stand must use one clearance zone');
      standZones.set(id, clearanceZoneId);
    }
  }
  if (new Set(standZones.values()).size !== standZones.size)
    throw new Error('Different stands need different clearance zones');

  const strip = runway.getPhysicalRunway(
    runway.getDirection(lead.runwayDirectionId).physicalRunwayId,
  );
  for (const { arrival, departureGround, departure } of flights) {
    if (!departure || !departureGround) continue;
    const direction = runway.getDirection(departureGround.runwayDirectionId);
    if (direction.physicalRunwayId !== strip.id)
      throw new Error('Sequenced flights must share one physical runway');
    const along = (point: EnuPointM) =>
      (point.eastM - direction.threshold.eastM) *
        Math.sin(direction.headingTrueRad) +
      (point.northM - direction.threshold.northM) *
        Math.cos(direction.headingTrueRad);
    const fixM = along(lead.approachStart);
    if (fixM <= 0) continue; // Departing away from the approach fix.
    const exitM =
      distance(strip.endpointA, strip.endpointB) +
      departure.exitDistanceBeyondRunwayM;
    // The runway frees as a departure passes its end. An arrival cleared at that
    // moment flies towards it until the departure leaves the modeled area.
    const closingM =
      (departure.exitDistanceBeyondRunwayM /
        arrival.type.modeledLiftoffSpeedMps) *
      Math.max(
        ...flights.map((item) => item.arrival.type.modeledApproachSpeedMps),
      );
    if (
      fixM - Math.max(patternRadiusM, closingM) - exitM <
      MIN_AIRBORNE_SPACING_M
    )
      throw new Error(
        'Approach fix is too close to opposite-direction departures',
      );
  }
}
