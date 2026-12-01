import type {
  AircraftInstance,
  ConflictZone,
  DomainEvent,
  EnuPointM,
  TaxiEdge,
  WorldState,
} from '../../../src/contracts.js';
import type { ArrivalConfiguration } from './arrival.js';
import type { DepartureGroundConfiguration } from './departure-ground.js';
import type { SurfaceScenario } from './surface.js';
import { RunwayCoordinator } from './runway.js';
import {
  ResourceArbiter,
  type ResourceDecision,
  type ResourceRequest,
} from './resources.js';
import { assertTickCount } from './clock.js';
import { TaxiGraph } from './taxi-graph.js';
import { TaxiPath, distance, headingDifference } from './taxi-path.js';
import { createTaxiMotionProfile, sampleTaxiMotion } from './taxi-motion.js';
import {
  assertOutsideRunways,
  boundsAreSeparated,
  taxiEdgesBounds,
} from './surface-safety.js';

type Emit = (event: Omit<DomainEvent, 'id' | 'tick' | 'sequence'>) => void;
export interface DepartureConfiguration {
  lineupEdgeIds: readonly string[];
  lineupHandoffTicks: number;
  takeoffHandoffTicks: number;
  /** Scripted controller permission; false demonstrates lineup without takeoff authority. */
  takeoffEnabled: boolean;
  takeoffAccelerationMps2: number;
  rotationSeconds: number;
  climbTransitionSeconds: number;
  exitDistanceBeyondRunwayM: number;
}

/** One synthetic departure, continuing the retained taxi hold. No wind or certified performance. */
export class DepartureController {
  private readonly config: DepartureConfiguration;
  private readonly aircraftId: string;
  private readonly directionId: string;
  private readonly resourceId: string;
  private readonly requestId: string;
  private readonly parentRequestId: string;
  private readonly routeId: string;
  private readonly entryNodeId: string;
  private readonly edges: TaxiEdge[];
  private readonly path: TaxiPath;
  private readonly profile: ReturnType<typeof createTaxiMotionProfile>;
  private readonly groundResources: string[];
  private readonly lineupPosition: EnuPointM;
  private readonly heading: number;
  private readonly footprintRadiusM: number;
  private readonly runwayRemainingM: number;
  private readonly liftoffSpeedMps: number;
  private readonly climbMps: number;
  private readonly rollSeconds: number;
  private readonly rollDistanceM: number;
  private readonly flightSeconds: number;
  private stage:
    'WAIT_RUNWAY' | 'LINEUP' | 'WAIT_TAKEOFF' | 'FLIGHT' | 'DONE' | undefined;
  private readyTick = 0;
  private startedTick = 0;
  private groundReleased = false;
  private runwayReleased = false;
  private denied = false;

  constructor(
    config: DepartureConfiguration,
    arrival: ArrivalConfiguration,
    ground: DepartureGroundConfiguration,
    surface: SurfaceScenario,
    zones: readonly ConflictZone[],
    private readonly runway: RunwayCoordinator,
  ) {
    this.config = structuredClone(config);
    this.aircraftId = arrival.aircraftId;
    this.directionId = ground.runwayDirectionId;
    this.requestId = `departure:runway:${this.aircraftId}`;
    this.parentRequestId = `departure-ground:move:${this.aircraftId}`;
    this.routeId = `departure:lineup:${this.aircraftId}`;
    for (const ticks of [
      config.lineupHandoffTicks,
      config.takeoffHandoffTicks,
    ]) {
      assertTickCount(ticks);
      if (!ticks)
        throw new Error('Departure runway handoffs require a positive delay');
    }
    this.liftoffSpeedMps = arrival.type.modeledLiftoffSpeedMps;
    this.climbMps = arrival.type.modeledInitialClimbMps;
    if (
      typeof config.takeoffEnabled !== 'boolean' ||
      ![
        config.takeoffAccelerationMps2,
        config.rotationSeconds,
        config.climbTransitionSeconds,
        config.exitDistanceBeyondRunwayM,
        this.liftoffSpeedMps,
        this.climbMps,
      ].every((value) => Number.isFinite(value) && value > 0)
    )
      throw new Error('Departure performance must be finite and positive');
    const graph = new TaxiGraph(surface.nodes, surface.edges, zones);
    const direction = runway.getDirection(this.directionId);
    const strip = runway.getPhysicalRunway(direction.physicalRunwayId);
    this.resourceId = strip.protectedZoneId;
    this.heading = direction.headingTrueRad;
    this.edges = config.lineupEdgeIds.map((id) =>
      surface.edges.find((edge) => edge.id === id)!,
    );
    if (
      !this.edges.length ||
      new Set(config.lineupEdgeIds).size !== this.edges.length ||
      this.edges.some(
        (edge) =>
          !edge ||
          !edge.enabled ||
          (edge.maxWingspanM !== undefined &&
            edge.maxWingspanM < arrival.type.wingspanM) ||
          (edge.minTurnRadiusM !== undefined &&
            edge.minTurnRadiusM < arrival.type.minGroundTurnRadiusM) ||
          edge.conflictZoneIds.length !== 1 ||
          edge.conflictZoneIds[0] !== this.resourceId,
      )
    )
      throw new Error(
        'Lineup needs a complete, aircraft-compatible, runway-protected path',
      );
    this.edges = structuredClone(this.edges);
    this.path = new TaxiPath(this.edges);
    const inbound = graph.findRoute(
      ground.rampBoundaryNodeId,
      ground.holdNodeId,
      arrival.type,
    );
    this.entryNodeId = this.edges.at(-1)!.toNodeId;
    const entry = graph.nodes.get(this.entryNodeId)!;
    if (
      !inbound?.length ||
      this.edges[0]!.fromNodeId !== ground.holdNodeId ||
      !direction.departureEntryNodeIds.includes(this.entryNodeId) ||
      entry.kind !== 'RUNWAY_ENTRY' ||
      entry.relatedRunwayId !== strip.id ||
      this.path.minimumRadiusM < arrival.type.minGroundTurnRadiusM
    )
      throw new Error(
        'Lineup must connect the departure hold to its runway entry',
      );
    new TaxiPath([...inbound, ...this.edges]);
    this.groundResources = [
      ...new Set(inbound.flatMap((edge) => [...edge.conflictZoneIds])),
    ].sort();
    if (this.groundResources.includes(this.resourceId))
      throw new Error('Departure hold must remain outside runway protection');
    assertOutsideRunways(
      this.edges,
      arrival.type,
      runway.getPhysicalRunways().filter((item) => item.id !== strip.id),
    );
    this.footprintRadiusM = Math.hypot(
      arrival.type.lengthM / 2,
      arrival.type.wingspanM / 2,
    );
    this.lineupPosition = this.path.sample(this.path.lengthM).position;
    const along = (point: EnuPointM) =>
      (point.eastM - direction.threshold.eastM) * Math.sin(this.heading) +
      (point.northM - direction.threshold.northM) * Math.cos(this.heading);
    const lateral = (point: EnuPointM) =>
      (point.eastM - direction.threshold.eastM) * Math.cos(this.heading) -
      (point.northM - direction.threshold.northM) * Math.sin(this.heading);
    const stripLength = distance(strip.endpointA, strip.endpointB);
    const bounds = taxiEdgesBounds(this.edges);
    for (const eastM of [bounds.minEastM, bounds.maxEastM])
      for (const northM of [bounds.minNorthM, bounds.maxNorthM]) {
        const projection = along({
          eastM,
          northM,
          upM: direction.threshold.upM,
        });
        if (
          projection <= this.footprintRadiusM ||
          projection >= stripLength - this.footprintRadiusM
        )
          throw new Error(
            'Lineup footprint must remain within the runway ends',
          );
      }
    this.runwayRemainingM = stripLength - along(this.lineupPosition);
    const hold = this.path.sample(0).position;
    if (
      Math.abs(lateral(hold)) <= strip.widthM / 2 + this.footprintRadiusM ||
      Math.abs(lateral(this.lineupPosition)) > 1e-6 ||
      Math.abs(this.lineupPosition.upM - direction.threshold.upM) > 1e-6 ||
      along(this.lineupPosition) <= this.footprintRadiusM ||
      Math.abs(
        headingDifference(
          this.path.sample(this.path.lengthM).headingTrueRad,
          this.heading,
        ),
      ) > 1e-6
    )
      throw new Error(
        'Lineup must start fully outside and finish aligned on the runway',
      );
    // The entire straight departure must stay clear before relinquishing the ground lanes.
    const exit = this.positionAt(
      this.runwayRemainingM + config.exitDistanceBeyondRunwayM,
      0,
    );
    if (
      !boundsAreSeparated(
        {
          minEastM: Math.min(this.lineupPosition.eastM, exit.eastM),
          maxEastM: Math.max(this.lineupPosition.eastM, exit.eastM),
          minNorthM: Math.min(this.lineupPosition.northM, exit.northM),
          maxNorthM: Math.max(this.lineupPosition.northM, exit.northM),
        },
        taxiEdgesBounds(
          surface.edges.filter((edge) =>
            edge.conflictZoneIds.some((id) =>
              this.groundResources.includes(id),
            ),
          ),
        ),
        ground.laneHalfWidthM + this.footprintRadiusM,
      )
    )
      throw new Error(
        'Lined-up aircraft and departure path must fully clear the ground lanes',
      );
    this.profile = createTaxiMotionProfile(
      this.path.lengthM,
      Math.min(
        arrival.type.taxiSpeedLimitMps,
        ...this.edges.map((edge) => edge.maxGroundSpeedMps),
        Math.sqrt(
          (arrival.type.maxTaxiLateralAccelerationMps2 ?? 0.8) *
            this.path.minimumRadiusM,
        ),
      ),
      arrival.type.maxTaxiAccelerationMps2,
      arrival.type.maxGroundBrakingMps2,
    );
    this.rollSeconds = this.liftoffSpeedMps / config.takeoffAccelerationMps2;
    this.rollDistanceM =
      this.liftoffSpeedMps ** 2 / (2 * config.takeoffAccelerationMps2);
    if (
      this.rollDistanceM + this.footprintRadiusM >= this.runwayRemainingM ||
      config.rotationSeconds > this.rollSeconds ||
      config.exitDistanceBeyondRunwayM <= this.footprintRadiusM
    )
      throw new Error(
        'Departure performance requires sufficient runway and a clear world exit',
      );
    this.flightSeconds =
      this.rollSeconds +
      (this.runwayRemainingM +
        config.exitDistanceBeyondRunwayM -
        this.rollDistanceM) /
        this.liftoffSpeedMps;
    assertTickCount(this.durationTicks);
  }

  private get durationTicks(): number {
    return (
      Math.ceil((this.profile.durationSeconds + this.flightSeconds) / 0.1) +
      this.config.takeoffHandoffTicks +
      4
    );
  }
  ownsRequest(id: string): boolean {
    return id === this.requestId;
  }

  prepare(world: WorldState, emit: Emit): ResourceRequest[] {
    const aircraft = world.aircraft[this.aircraftId]!;
    if (!this.stage) {
      if (aircraft.phase !== 'HOLD_SHORT') return [];
      this.assertStopped(aircraft, false);
      this.assertClaims(
        world,
        aircraft,
        this.parentRequestId,
        this.groundResources,
      );
      this.stage = 'WAIT_RUNWAY';
      this.readyTick = world.tick + this.config.lineupHandoffTicks;
      emit({ type: 'DEPARTURE_RUNWAY_HANDOFF', aircraftId: aircraft.id });
    }
    if (this.stage === 'WAIT_RUNWAY') {
      this.assertStopped(aircraft, false);
      this.assertClaims(
        world,
        aircraft,
        this.parentRequestId,
        this.groundResources,
      );
      if (world.tick < this.readyTick) return [];
      return [
        {
          id: this.requestId,
          aircraftId: aircraft.id,
          resourceIds: [this.resourceId],
          continuesRequestId: this.parentRequestId,
          requestedTick: this.readyTick,
          startsTick: world.tick,
          endsTick: world.tick + this.durationTicks,
          priority: 0,
          retainUntilReleased: true,
        },
      ];
    }
    if (this.stage === 'WAIT_TAKEOFF') {
      this.assertStopped(aircraft, true);
      this.assertClaims(world, aircraft, this.requestId, [this.resourceId]);
      if (!this.config.takeoffEnabled || world.tick < this.readyTick) return [];
      this.runway.authorizeDeparture(
        world,
        aircraft,
        'TAKEOFF',
        this.directionId,
        this.entryNodeId,
        this.requestId,
        Math.ceil(this.flightSeconds / 0.1) + 2,
        emit,
      );
      this.stage = 'FLIGHT';
      this.startedTick = world.tick;
      this.phase(world, 'TAKEOFF_ROLL', 'TAKEOFF_ROLL_STARTED', emit);
      aircraft.waitReason = 'NONE';
    }
    return [];
  }
  accept(world: WorldState, decision: ResourceDecision, emit: Emit): void {
    if (
      this.stage !== 'WAIT_RUNWAY' ||
      decision.requestId !== this.requestId ||
      world.tick < this.readyTick
    )
      throw new Error('Unexpected departure runway decision');
    const aircraft = world.aircraft[this.aircraftId]!;
    this.assertStopped(aircraft, false);
    this.assertClaims(
      world,
      aircraft,
      this.parentRequestId,
      this.groundResources,
    );
    if (!decision.granted) {
      if (!this.denied)
        emit({
          type: 'DEPARTURE_RUNWAY_WAITING',
          aircraftId: aircraft.id,
          reasonCode: 'RUNWAY_SLOT',
        });
      this.denied = true;
      aircraft.waitReason = 'RUNWAY_SLOT';
      return;
    }
    aircraft.activeReservationIds.push(
      ...decision.reservations.map((item) => item.id),
    );
    this.assertClaims(world, aircraft, this.requestId, [this.resourceId]);
    this.runway.authorizeDeparture(
      world,
      aircraft,
      'LINE_UP',
      this.directionId,
      this.entryNodeId,
      this.requestId,
      Math.ceil(this.profile.durationSeconds / 0.1) + 2,
      emit,
    );
    for (const item of decision.reservations)
      emit({
        type: 'RESERVATION_GRANTED',
        aircraftId: aircraft.id,
        resourceId: item.resourceId,
      });
    world.routes[this.routeId] = {
      id: this.routeId,
      aircraftId: aircraft.id,
      edgeIds: this.edges.map((edge) => edge.id),
      destinationNodeId: this.entryNodeId,
      createdTick: world.tick,
      validatedForAircraftTypeId: aircraft.aircraftTypeId,
    };
    aircraft.activeRouteId = this.routeId;
    aircraft.activeRouteCursor = 0;
    aircraft.waitReason = 'NONE';
    this.stage = 'LINEUP';
    this.startedTick = world.tick;
    this.phase(world, 'LINE_UP', 'LINEUP_STARTED', emit);
  }

  move(world: WorldState, arbiter: ResourceArbiter, emit: Emit): void {
    if (this.stage !== 'LINEUP' && this.stage !== 'FLIGHT') return;
    const aircraft = world.aircraft[this.aircraftId]!;
    const action = this.stage === 'LINEUP' ? 'LINE_UP' : 'TAKEOFF';
    if (
      !this.runway.hasDepartureClearance(
        world,
        aircraft,
        action,
        this.directionId,
        this.entryNodeId,
      ) ||
      aircraft.pushbackStatus !== 'COMPLETE' ||
      (this.stage === 'LINEUP'
        ? aircraft.phase !== 'LINE_UP' ||
          aircraft.flightMode !== 'SURFACE' ||
          aircraft.activeRouteId !== this.routeId
        : !(
            (aircraft.phase === 'TAKEOFF_ROLL' &&
              aircraft.flightMode === 'SURFACE') ||
            (aircraft.phase === 'INITIAL_CLIMB' &&
              aircraft.flightMode === 'AIR')
          ))
    )
      throw new Error(
        'Departure motion requires scoped runway authority and the correct phase',
      );
    if (!this.groundReleased)
      this.assertClaims(
        world,
        aircraft,
        this.parentRequestId,
        this.groundResources,
      );
    if (!this.runwayReleased)
      this.assertClaims(world, aircraft, this.requestId, [this.resourceId]);
    const seconds = (world.tick - this.startedTick) * 0.1;
    if (this.stage === 'LINEUP') {
      const motion = sampleTaxiMotion(this.profile, seconds);
      const pose = this.path.sample(motion.distanceM);
      aircraft.pose.position = pose.position;
      aircraft.pose.headingTrueRad = pose.headingTrueRad;
      aircraft.groundSpeedMps = motion.speedMps;
      aircraft.activeRouteCursor = pose.edgeIndex;
      if (seconds < this.profile.durationSeconds) return;
      this.completeClearance(world, aircraft);
      delete aircraft.activeRouteId;
      delete aircraft.activeRouteCursor;
      // Constructor proves the full footprint and entire remaining path clear this envelope.
      this.release(world, aircraft, arbiter, this.parentRequestId, emit);
      this.groundReleased = true;
      emit({
        type: 'DEPARTURE_GROUND_VACATED',
        aircraftId: aircraft.id,
        details: { fullFootprintClear: true },
      });
      this.stage = 'WAIT_TAKEOFF';
      this.readyTick = world.tick + this.config.takeoffHandoffTicks;
      aircraft.waitReason = 'CLEARANCE_REQUIRED';
      emit({ type: 'LINEUP_COMPLETE', aircraftId: aircraft.id });
      return;
    }
    const t = Math.min(seconds, this.flightSeconds);
    const rollTime = Math.min(t, this.rollSeconds),
      climbTime = Math.max(0, t - this.rollSeconds);
    const travel =
      0.5 * this.config.takeoffAccelerationMps2 * rollTime ** 2 +
      this.liftoffSpeedMps * climbTime;
    const rampTime = Math.min(climbTime, this.config.climbTransitionSeconds);
    const height =
      this.climbMps *
      (rampTime ** 2 / (2 * this.config.climbTransitionSeconds) +
        Math.max(0, climbTime - this.config.climbTransitionSeconds));
    aircraft.pose.position = this.positionAt(travel, height);
    aircraft.pose.headingTrueRad = this.heading;
    aircraft.pose.pitchRad =
      Math.atan2(this.climbMps, this.liftoffSpeedMps) *
      Math.max(
        0,
        Math.min(
          1,
          (t - this.rollSeconds + this.config.rotationSeconds) /
            this.config.rotationSeconds,
        ),
      );
    aircraft.pose.rollRad = 0;
    aircraft.groundSpeedMps = this.config.takeoffAccelerationMps2 * rollTime;
    aircraft.verticalSpeedMps =
      (this.climbMps * rampTime) / this.config.climbTransitionSeconds;
    aircraft.airSpeedMps = Math.hypot(
      aircraft.groundSpeedMps,
      aircraft.verticalSpeedMps,
    );
    if (t >= this.rollSeconds && aircraft.phase === 'TAKEOFF_ROLL') {
      aircraft.flightMode = 'AIR';
      this.phase(world, 'INITIAL_CLIMB', 'AIRCRAFT_LIFTOFF', emit);
    }
    if (
      !this.runwayReleased &&
      aircraft.flightMode === 'AIR' &&
      travel > this.runwayRemainingM + this.footprintRadiusM
    ) {
      this.release(world, aircraft, arbiter, this.requestId, emit);
      this.runwayReleased = true;
      emit({
        type: 'DEPARTURE_RUNWAY_VACATED',
        aircraftId: aircraft.id,
        resourceId: this.resourceId,
        details: { fullFootprintClear: true },
      });
    }
    if (seconds >= this.flightSeconds) {
      if (!this.runwayReleased)
        throw new Error('Departure cannot exit while occupying the runway');
      this.completeClearance(world, aircraft);
      this.phase(world, 'EXITED', 'DEPARTURE_EXITED', emit);
      this.stage = 'DONE';
    }
  }

  private positionAt(travel: number, height: number): EnuPointM {
    return {
      eastM: this.lineupPosition.eastM + Math.sin(this.heading) * travel,
      northM: this.lineupPosition.northM + Math.cos(this.heading) * travel,
      upM: this.lineupPosition.upM + height,
    };
  }
  private assertStopped(aircraft: AircraftInstance, linedUp: boolean): void {
    const pose = this.path.sample(linedUp ? this.path.lengthM : 0);
    if (
      aircraft.phase !== (linedUp ? 'LINE_UP' : 'HOLD_SHORT') ||
      aircraft.flightMode !== 'SURFACE' ||
      aircraft.pushbackStatus !== 'COMPLETE' ||
      aircraft.assignedRunwayDirectionId !== this.directionId ||
      aircraft.groundSpeedMps !== 0 ||
      aircraft.airSpeedMps !== 0 ||
      aircraft.verticalSpeedMps !== 0 ||
      aircraft.activeClearanceIds.length ||
      aircraft.activeRouteId ||
      distance(aircraft.pose.position, pose.position) > 1e-6 ||
      Math.abs(
        headingDifference(aircraft.pose.headingTrueRad, pose.headingTrueRad),
      ) > 1e-6
    )
      throw new Error(
        'Runway handoff requires a stopped, aligned, tug-free aircraft',
      );
  }
  private assertClaims(
    world: WorldState,
    aircraft: AircraftInstance,
    requestId: string,
    resources: readonly string[],
  ): void {
    if (
      !resources.every((resourceId) =>
        aircraft.activeReservationIds.some((id) => {
          const item = world.reservations[id];
          return (
            item?.requestId === requestId &&
            item.aircraftId === aircraft.id &&
            item.resourceId === resourceId &&
            item.status === 'ACTIVE' &&
            item.releasePolicy === 'EXPLICIT' &&
            item.startsTick <= world.tick
          );
        }),
      )
    )
      throw new Error(
        'Departure requires complete retained runway and ground protection',
      );
  }
  private completeClearance(
    world: WorldState,
    aircraft: AircraftInstance,
  ): void {
    for (const id of aircraft.activeClearanceIds)
      world.clearances[id]!.status = 'COMPLETED';
    aircraft.activeClearanceIds = [];
  }
  private release(
    _world: WorldState,
    aircraft: AircraftInstance,
    arbiter: ResourceArbiter,
    requestId: string,
    emit: Emit,
  ): void {
    const released = arbiter.releaseRequest(requestId);
    aircraft.activeReservationIds = aircraft.activeReservationIds.filter(
      (id) => !released.some((item) => item.id === id),
    );
    for (const item of released)
      emit({
        type: 'RESERVATION_RELEASED',
        aircraftId: aircraft.id,
        resourceId: item.resourceId,
      });
  }
  private phase(
    world: WorldState,
    phase: AircraftInstance['phase'],
    type: string,
    emit: Emit,
  ): void {
    const aircraft = world.aircraft[this.aircraftId]!;
    aircraft.phase = phase;
    aircraft.phaseSinceTick = world.tick;
    emit({ type, aircraftId: aircraft.id });
  }
}
