import type {
  ConflictZone,
  DomainEvent,
  WorldState,
} from '../../../src/contracts.js';
import { assertTickCount, SimulationClock } from './clock.js';
import type { SimulationRate } from './clock.js';
import { SeededRandom } from './random.js';
import { ResourceArbiter, compareRequests, compareIds } from './resources.js';
import type { ResourceRequest } from './resources.js';
import { SurfaceController } from './surface.js';
import type { SurfaceScenario } from './surface.js';
import { RunwayCoordinator } from './runway.js';
import type { CrossingRequest, RunwayConfiguration } from './runway.js';
import { ArrivalController } from './arrival.js';
import type { ArrivalConfiguration } from './arrival.js';
import { ArrivalGroundController } from './arrival-ground.js';
import type { ArrivalGroundConfiguration } from './arrival-ground.js';
import { TurnaroundPushbackController } from './turnaround-pushback.js';
import type { TurnaroundPushbackConfiguration } from './turnaround-pushback.js';
import { DepartureGroundController } from './departure-ground.js';
import type { DepartureGroundConfiguration } from './departure-ground.js';
import {
  DepartureController,
  type DepartureConfiguration,
} from './departure.js';

export interface EngineConfiguration {
  scenarioId: string;
  airportDatasetId: string;
  seed: number;
  conflictZones?: readonly ConflictZone[];
  surface?: SurfaceScenario;
  runways?: RunwayConfiguration;
  arrival?: ArrivalConfiguration;
  arrivalGround?: ArrivalGroundConfiguration;
  turnaroundPushback?: TurnaroundPushbackConfiguration;
  departureGround?: DepartureGroundConfiguration;
  departure?: DepartureConfiguration;
}

export interface QueuedResourceRequest {
  id: string;
  aircraftId: string;
  resourceIds: readonly string[];
  durationTicks: number;
  priority?: number;
  /** Maximum wait; a grant may still occur on the deadline tick. Defaults to 300. */
  maxWaitTicks?: number;
  retainUntilReleased?: boolean;
}

interface WaitingRequest {
  request: QueuedResourceRequest;
  requestedTick: number;
  denied: boolean;
}

export type EventInput = Omit<DomainEvent, 'id' | 'tick' | 'sequence'>;
interface ScheduledEvent {
  tick: number;
  priority: number;
  insertion: number;
  event: EventInput;
}

/** Authoritative fixed-step timeline, resource coordination, and optional synthetic surface motion. */
export class SimulationEngine {
  private readonly clock = new SimulationClock();
  private readonly random: SeededRandom;
  private readonly world: WorldState;
  private pending: ScheduledEvent[] = [];
  private insertion = 0;
  private eventSequence = 0;
  private readonly arbiter: ResourceArbiter;
  private readonly resourceRequests = new Map<string, WaitingRequest>();
  private resourceReleases: { tick: number; requestId: string }[] = [];
  private readonly resourceRequestIds = new Set<string>();
  private readonly surface: SurfaceController | undefined;
  private readonly runway: RunwayCoordinator | undefined;
  private readonly arrival: ArrivalController | undefined;
  private readonly arrivalGround: ArrivalGroundController | undefined;
  private readonly turnaroundPushback: TurnaroundPushbackController | undefined;
  private readonly departureGround: DepartureGroundController | undefined;
  private readonly departure: DepartureController | undefined;

  constructor(config: EngineConfiguration) {
    if (!config.scenarioId || !config.airportDatasetId) {
      throw new Error('Scenario and airport dataset IDs are required');
    }
    this.random = new SeededRandom(config.seed);
    this.arbiter = new ResourceArbiter(config.conflictZones ?? []);
    this.world = {
      tick: 0,
      scenarioId: config.scenarioId,
      airportDatasetId: config.airportDatasetId,
      rngState: config.seed,
      aircraft: {},
      clearances: {},
      reservations: {},
      routes: {},
      events: [],
    };
    this.runway = config.runways
      ? new RunwayCoordinator(
          config.runways,
          config.conflictZones ?? [],
          config.surface?.nodes ?? [],
          config.surface?.edges ?? [],
        )
      : undefined;
    this.surface = config.surface
      ? new SurfaceController(
          config.surface,
          config.conflictZones ?? [],
          this.world,
          this.runway,
        )
      : undefined;
    if (config.arrival && !this.runway)
      throw new Error('Arrival needs runway configuration');
    if (config.arrival && config.surface?.journeys.length)
      throw new Error(
        'Arrival slice currently requires isolated surface traffic',
      );
    this.arrival = config.arrival
      ? new ArrivalController(config.arrival, this.runway!, this.world)
      : undefined;
    if (
      config.arrivalGround &&
      (!config.arrival || !config.surface || !config.runways)
    )
      throw new Error(
        'Arrival ground handoff needs an arrival, surface graph, and runways',
      );
    this.arrivalGround = config.arrivalGround
      ? new ArrivalGroundController(
          config.arrivalGround,
          config.arrival!,
          config.surface!,
          config.conflictZones ?? [],
          config.runways!.physicalRunways,
        )
      : undefined;
    if (config.turnaroundPushback && !config.arrivalGround)
      throw new Error(
        'Turnaround/pushback requires an arrival-to-stand handoff',
      );
    this.turnaroundPushback = config.turnaroundPushback
      ? new TurnaroundPushbackController(
          config.turnaroundPushback,
          config.arrival!,
          config.arrivalGround!,
          config.surface!,
          config.conflictZones ?? [],
          config.runways!.physicalRunways,
        )
      : undefined;
    if (config.departureGround && !config.turnaroundPushback)
      throw new Error('Departure ground handoff requires turnaround/pushback');
    this.departureGround = config.departureGround
      ? new DepartureGroundController(
          config.departureGround,
          config.arrival!,
          config.turnaroundPushback!,
          config.surface!,
          config.conflictZones ?? [],
          config.runways!,
        )
      : undefined;
    if (config.departure && !config.departureGround)
      throw new Error(
        'Runway departure requires a protected departure ground handoff',
      );
    this.departure = config.departure
      ? new DepartureController(
          config.departure,
          config.arrival!,
          config.departureGround!,
          config.surface!,
          config.conflictZones ?? [],
          this.runway!,
        )
      : undefined;
  }

  get tick(): number {
    return this.clock.tick;
  }
  get paused(): boolean {
    return this.clock.paused;
  }
  pause(): void {
    this.clock.pause();
  }
  resume(): void {
    this.clock.resume();
  }
  setRate(rate: SimulationRate): void {
    this.clock.setRate(rate);
  }

  /** Detached projection: callers cannot mutate authoritative engine state. */
  getState(): WorldState {
    return structuredClone(this.world);
  }

  nextRandom(): number {
    const value = this.random.next();
    this.world.rngState = this.random.state;
    return value;
  }

  /** Participant IDs do not imply a spawned aircraft, a clearance, or motion. */
  scheduleResourceRequest(tick: number, request: QueuedResourceRequest): void {
    if (
      request.id.startsWith('surface:') ||
      request.id.startsWith('arrival:') ||
      request.id.startsWith('arrival-ground:') ||
      request.id.startsWith('pushback:') ||
      request.id.startsWith('departure-ground:') ||
      request.id.startsWith('departure:')
    )
      throw new Error('The controller request namespace is reserved');
    assertTickCount(tick);
    if (tick <= this.tick)
      throw new RangeError('Resource request must be scheduled in the future');
    assertTickCount(request.durationTicks);
    assertTickCount(request.maxWaitTicks ?? 300);
    assertTickCount(
      tick + (request.maxWaitTicks ?? 300) + request.durationTicks,
    );
    if (!request.durationTicks)
      throw new RangeError('Reservation duration must be positive');
    this.arbiter.validateRequest({
      ...request,
      requestedTick: this.tick,
      startsTick: this.tick,
      endsTick: this.tick + request.durationTicks,
      priority: request.priority ?? 0,
    });
    if (this.resourceRequestIds.has(request.id))
      throw new Error(`Duplicate resource request: ${request.id}`);
    this.resourceRequestIds.add(request.id);
    this.resourceRequests.set(request.id, {
      request: structuredClone(request),
      requestedTick: tick,
      denied: false,
    });
  }

  /** Release a whole granted bundle before arbitration at the nominated tick. */
  scheduleResourceRelease(tick: number, requestId: string): void {
    assertTickCount(tick);
    if (tick <= this.tick)
      throw new RangeError('Resource release must be scheduled in the future');
    if (!this.resourceRequestIds.has(requestId))
      throw new Error(`Unknown resource request: ${requestId}`);
    this.resourceReleases.push({ tick, requestId });
  }

  scheduleTaxiClearance(
    tick: number,
    aircraftId: string,
    validForTicks: number,
  ): void {
    assertTickCount(tick);
    if (tick <= this.tick)
      throw new RangeError('Taxi clearance must be scheduled in the future');
    if (!this.surface) throw new Error('No surface scenario configured');
    this.surface.scheduleClearance(tick, aircraftId, validForTicks);
  }

  /** A retained booking models protection only; it does not confer landing/takeoff permission. */
  scheduleRunwayReservation(
    tick: number,
    request: Omit<
      QueuedResourceRequest,
      'resourceIds' | 'retainUntilReleased'
    > & { runwayDirectionId: string },
  ): void {
    if (!this.runway) throw new Error('No runway configuration');
    this.scheduleResourceRequest(tick, {
      ...request,
      resourceIds: [
        this.runway.resourceForDirection(request.runwayDirectionId),
      ],
      retainUntilReleased: true,
    });
  }

  scheduleRunwayCrossing(tick: number, request: CrossingRequest): void {
    assertTickCount(tick);
    if (tick <= this.tick)
      throw new RangeError('Crossing request must be scheduled in the future');
    if (!this.runway) throw new Error('No runway configuration');
    this.runway.scheduleCrossing(tick, request, this.world);
  }
  getCrossingRequests() {
    return this.runway?.getPendingRequests(this.world.tick) ?? [];
  }
  getTaxiDurationTicks(aircraftId: string) {
    return this.surface?.getJourneyDurationTicks(aircraftId);
  }

  /** Lower priority numbers run first; insertion order breaks ties. Tick 0 is initial state. */
  schedule(tick: number, event: EventInput, priority = 0): void {
    assertTickCount(tick);
    if (tick <= this.tick)
      throw new RangeError('Schedule events strictly after the current tick');
    if (!Number.isSafeInteger(priority))
      throw new RangeError('Priority must be a safe integer');
    if (!event.type) throw new Error('Event type is required');
    this.pending.push({
      tick,
      priority,
      insertion: this.insertion++,
      event: structuredClone(event),
    });
    this.pending.sort(
      (a, b) =>
        a.tick - b.tick || a.priority - b.priority || a.insertion - b.insertion,
    );
  }

  /** Explicit stepping works while paused. No scheduled transition is skipped. */
  stepTicks(ticks: number): void {
    this.clock.step(ticks);
    this.processThroughCurrentTick();
  }

  advanceWallTime(elapsedMs: number): void {
    this.clock.advanceWallTime(elapsedMs);
    this.processThroughCurrentTick();
  }

  private processThroughCurrentTick(): void {
    // Execute every fixed tick so controllers can be added here without rate-dependent behavior.
    while (this.world.tick < this.clock.tick) {
      this.world.tick += 1;
      this.processResources();
      this.surface?.move(this.world, this.arbiter, (event) => this.emit(event));
      this.arrival?.move(this.world, this.arbiter, (event) => this.emit(event));
      this.arrivalGround?.move(this.world, this.arbiter, (event) =>
        this.emit(event),
      );
      this.turnaroundPushback?.move(this.world, this.arbiter, (event) =>
        this.emit(event),
      );
      this.departureGround?.move(this.world, this.arbiter, (event) =>
        this.emit(event),
      );
      this.departure?.move(this.world, this.arbiter, (event) =>
        this.emit(event),
      );
      if (this.surface || this.arrival) this.syncReservations();
      while (this.pending[0] && this.pending[0].tick <= this.world.tick) {
        const scheduled = this.pending.shift()!;
        this.emit(scheduled.event);
      }
    }
  }

  private emit(event: EventInput): void {
    const sequence = this.eventSequence++;
    this.world.events.push({
      ...event,
      id: `event-${sequence}`,
      tick: this.world.tick,
      sequence,
    });
  }

  private processResources(): void {
    this.runway?.prepare(this.world, (event) => this.emit(event));
    for (const reservation of this.arbiter.advanceTo(this.world.tick)) {
      this.emit({
        type: `RESERVATION_${reservation.status}`,
        aircraftId: reservation.aircraftId,
        resourceId: reservation.resourceId,
        details: {
          requestId: reservation.requestId,
          reservationId: reservation.id,
        },
      });
    }
    const dueReleases = this.resourceReleases
      .filter((release) => release.tick === this.world.tick)
      .sort((a, b) => compareIds(a.requestId, b.requestId));
    for (const release of dueReleases) {
      const granted = this.arbiter
        .getReservations()
        .some((reservation) => reservation.requestId === release.requestId);
      if (!granted) {
        this.emit({
          type: 'RESOURCE_RELEASE_REJECTED',
          reasonCode: 'REQUEST_NOT_GRANTED',
          details: { requestId: release.requestId },
        });
        continue;
      }
      for (const reservation of this.arbiter.releaseRequest(
        release.requestId,
      )) {
        this.emit({
          type: 'RESERVATION_RELEASED',
          aircraftId: reservation.aircraftId,
          resourceId: reservation.resourceId,
          details: {
            requestId: release.requestId,
            reservationId: reservation.id,
          },
        });
      }
    }
    this.resourceReleases = this.resourceReleases.filter(
      (release) => release.tick > this.world.tick,
    );
    const requests: ResourceRequest[] = [];
    for (const waiting of this.resourceRequests.values()) {
      if (waiting.requestedTick > this.world.tick) continue;
      const request = waiting.request;
      requests.push({
        id: request.id,
        aircraftId: request.aircraftId,
        resourceIds: request.resourceIds,
        priority: request.priority ?? 0,
        requestedTick: waiting.requestedTick,
        startsTick: this.world.tick,
        endsTick: this.world.tick + request.durationTicks,
        ...(request.retainUntilReleased ? { retainUntilReleased: true } : {}),
      });
    }
    const eligible = requests.sort(compareRequests).filter((request) => {
      const waiting = this.resourceRequests.get(request.id)!;
      if (
        this.world.tick <=
        waiting.requestedTick + (waiting.request.maxWaitTicks ?? 300)
      )
        return true;
      this.emit({
        type: 'RESOURCE_REQUEST_TIMED_OUT',
        aircraftId: request.aircraftId,
        reasonCode: 'WAIT_LIMIT_EXCEEDED',
        details: { requestId: request.id },
      });
      this.resourceRequests.delete(request.id);
      return false;
    });
    const surfaceRequests =
      this.surface?.prepare(this.world, (event) => this.emit(event)) ?? [];
    for (const decision of this.arbiter.reserveBatch([
      ...eligible,
      ...surfaceRequests,
      ...(this.arrival?.prepare(this.world) ?? []),
      ...(this.arrivalGround?.prepare(this.world, (event) =>
        this.emit(event),
      ) ?? []),
      ...(this.turnaroundPushback?.prepare(this.world, (event) =>
        this.emit(event),
      ) ?? []),
      ...(this.departureGround?.prepare(this.world, (event) =>
        this.emit(event),
      ) ?? []),
      ...(this.departure?.prepare(this.world, (event) => this.emit(event)) ??
        []),
    ])) {
      if (this.departure?.ownsRequest(decision.requestId)) {
        this.syncReservations();
        this.departure.accept(this.world, decision, (event) =>
          this.emit(event),
        );
        continue;
      }
      if (this.departureGround?.ownsRequest(decision.requestId)) {
        this.syncReservations();
        this.departureGround.accept(this.world, decision, (event) =>
          this.emit(event),
        );
        continue;
      }
      if (this.turnaroundPushback?.ownsRequest(decision.requestId)) {
        this.syncReservations();
        this.turnaroundPushback.accept(this.world, decision, (event) =>
          this.emit(event),
        );
        continue;
      }
      if (this.arrivalGround?.ownsRequest(decision.requestId)) {
        this.syncReservations();
        this.arrivalGround.accept(this.world, decision, (event) =>
          this.emit(event),
        );
        continue;
      }
      if (this.arrival?.ownsRequest(decision.requestId)) {
        this.arrival.accept(this.world, decision, (event) => this.emit(event));
        continue;
      }
      if (this.surface?.ownsRequest(decision.requestId)) {
        this.surface.acceptDecision(this.world, decision, (event) =>
          this.emit(event),
        );
        continue;
      }
      const waiting = this.resourceRequests.get(decision.requestId)!;
      if (decision.granted) {
        for (const reservation of decision.reservations) {
          this.emit({
            type: 'RESERVATION_GRANTED',
            aircraftId: reservation.aircraftId,
            resourceId: reservation.resourceId,
            details: {
              requestId: reservation.requestId,
              reservationId: reservation.id,
              startsTick: reservation.startsTick,
              endsTick: reservation.endsTick,
            },
          });
        }
        this.resourceRequests.delete(decision.requestId);
      } else if (!waiting.denied) {
        this.emit({
          type: 'RESOURCE_REQUEST_WAITING',
          aircraftId: waiting.request.aircraftId,
          reasonCode: decision.reasonCode,
          details: {
            requestId: decision.requestId,
            blockingReservationId: decision.blockingReservationId,
          },
        });
        waiting.denied = true;
      }
    }
    this.syncReservations();
  }

  private syncReservations(): void {
    this.world.reservations = Object.fromEntries(
      this.arbiter
        .getReservations()
        .map((reservation) => [reservation.id, reservation]),
    );
  }
}
