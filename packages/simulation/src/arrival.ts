import type {
  AircraftInstance,
  AircraftType,
  DomainEvent,
  EnuPointM,
  FlightPhase,
  TaxiEdge,
  WorldState,
} from '../../../src/contracts.js';
import type { ResourceDecision, ResourceRequest } from './resources.js';
import type { RunwayCoordinator } from './runway.js';
import { ResourceArbiter } from './resources.js';
import { assertTickCount } from './clock.js';
import { TaxiPath, distance, headingDifference } from './taxi-path.js';

type Emit = (event: Omit<DomainEvent, 'id' | 'tick' | 'sequence'>) => void;
export interface ArrivalConfiguration {
  aircraftId: string;
  callsign: string;
  type: AircraftType;
  runwayDirectionId: string;
  approachStart: EnuPointM;
  touchdownDistanceM: number;
  brakingMps2: number;
  exitSpeedMps: number;
  flareSeconds: number;
  goAround: { straightClimbSeconds: number; bankAngleRad: number };
  exitEdges: readonly TaxiEdge[];
  /** Needed to share the runway with other flights. Without it, a busy runway means go-around. */
  sequencing?: ArrivalSequencingConfiguration;
}
export interface ArrivalSequencingConfiguration {
  /** Earliest airspace entry; an occupied approach fix delays it further. */
  entryTick: number;
  /** Held from entry until this aircraft is spaced clear of the holding pattern. */
  approachZoneId: string;
  /** Where the aircraft stops after landing; held until it has taxied clear. */
  exitHoldZoneId: string;
  /** Minimum straight time between the holding pattern's two half-turns. */
  holdingLegSeconds: number;
  /** Distance beyond the pattern's reach before a following arrival may enter. */
  separationM: number;
}

/** Coordinated-turn approximation in still air; not an aircraft dynamics model. */
export function goAroundRadiusM(config: ArrivalConfiguration): number {
  return (
    config.type.modeledApproachSpeedMps ** 2 /
    (9.80665 * Math.tan(config.goAround.bankAngleRad))
  );
}

/** One synthetic arrival: protected final, level-off flare, rollout, and a validated exit path. */
export class ArrivalController {
  private readonly config: ArrivalConfiguration;
  private readonly touchdown: EnuPointM;
  private readonly heading: number;
  private readonly approachSeconds: number;
  private readonly rolloutSeconds: number;
  private readonly rolloutDistance: number;
  private readonly exitPath: TaxiPath;
  private readonly exitCruiseSeconds: number;
  private readonly durationTicks: number;
  private readonly physicalId: string;
  private readonly resourceId: string;
  private readonly stripWidth: number;
  private readonly goAroundRadius: number;
  private started = false;
  private denied = false;
  private done = false;
  private vacated = false;
  private readonly sequencing: ArrivalSequencingConfiguration | undefined;
  private readonly routeId: string;
  private readonly landRequestId: string;
  private readonly enterRequestId: string;
  private readonly holdingLapTicks: number = 0;
  private entered = false;
  private entryDelayed = false;
  private approachReleased = false;
  /** Tick at which the aircraft is, or will next be, exactly at the approach fix. */
  private fixTick = 0;
  private holdingSinceTick: number | undefined;

  constructor(
    config: ArrivalConfiguration,
    private readonly runway: RunwayCoordinator,
    world: WorldState,
  ) {
    this.config = structuredClone(config);
    const direction = runway.getDirection(config.runwayDirectionId);
    const strip = runway.getPhysicalRunway(direction.physicalRunwayId);
    this.physicalId = strip.id;
    this.resourceId = strip.protectedZoneId;
    this.stripWidth = strip.widthM;
    this.heading = direction.headingTrueRad;
    if (
      !config.aircraftId ||
      !config.callsign ||
      Object.hasOwn(world.aircraft, config.aircraftId) ||
      ![
        config.touchdownDistanceM,
        config.type.modeledApproachSpeedMps,
        config.brakingMps2,
        config.exitSpeedMps,
        config.type.lengthM,
        config.type.wingspanM,
        config.type.minGroundTurnRadiusM,
        config.type.taxiSpeedLimitMps,
        config.type.maxGroundBrakingMps2,
        config.type.maxTaxiLateralAccelerationMps2 ?? 0,
        config.type.modeledInitialClimbMps,
        config.flareSeconds,
        config.goAround.straightClimbSeconds,
        config.goAround.bankAngleRad,
      ].every((value) => Number.isFinite(value) && value > 0) ||
      // The guarded FLARE phase must be sampled before the touchdown tick.
      config.flareSeconds <= 0.1 ||
      config.goAround.bankAngleRad > Math.PI / 6 ||
      config.exitSpeedMps >= config.type.modeledApproachSpeedMps ||
      config.exitSpeedMps > config.type.taxiSpeedLimitMps ||
      config.brakingMps2 > config.type.maxGroundBrakingMps2 ||
      config.type.wingspanM >= strip.widthM ||
      ![
        config.approachStart.eastM,
        config.approachStart.northM,
        config.approachStart.upM,
      ].every(Number.isFinite)
    )
      throw new Error('Invalid synthetic arrival performance or identity');
    this.goAroundRadius = goAroundRadiusM(config);
    const forward = {
      east: Math.sin(this.heading),
      north: Math.cos(this.heading),
    };
    this.touchdown = {
      eastM:
        direction.threshold.eastM + config.touchdownDistanceM * forward.east,
      northM:
        direction.threshold.northM + config.touchdownDistanceM * forward.north,
      upM: direction.threshold.upM,
    };
    const startAhead =
      (config.approachStart.eastM - direction.threshold.eastM) * forward.east +
      (config.approachStart.northM - direction.threshold.northM) *
        forward.north;
    const startSide =
      (config.approachStart.eastM - direction.threshold.eastM) * forward.north -
      (config.approachStart.northM - direction.threshold.northM) * forward.east;
    if (
      startAhead >= -config.type.lengthM ||
      Math.abs(startSide) > 1e-6 ||
      config.approachStart.upM <= this.touchdown.upM
    )
      throw new Error(
        'Arrival must start aligned and airborne outside the runway',
      );
    this.approachSeconds =
      (config.touchdownDistanceM - startAhead) /
      config.type.modeledApproachSpeedMps;
    if (
      this.approachSeconds <= config.flareSeconds ||
      !Number.isFinite(this.goAroundRadius) ||
      -startAhead <=
        config.type.modeledApproachSpeedMps *
          config.goAround.straightClimbSeconds +
          this.goAroundRadius +
          Math.hypot(config.type.lengthM / 2, config.type.wingspanM / 2)
    )
      throw new Error(
        'Approach is too short for flare and protected go-around',
      );
    this.rolloutSeconds =
      (config.type.modeledApproachSpeedMps - config.exitSpeedMps) /
      config.brakingMps2;
    this.rolloutDistance =
      ((config.type.modeledApproachSpeedMps + config.exitSpeedMps) *
        this.rolloutSeconds) /
      2;
    if (
      config.touchdownDistanceM +
        this.rolloutDistance +
        config.type.lengthM / 2 >=
      distance(strip.endpointA, strip.endpointB)
    )
      throw new Error('Insufficient runway for modeled rollout');
    this.exitPath = new TaxiPath(config.exitEdges);
    const expectedExit = {
      eastM: this.touchdown.eastM + forward.east * this.rolloutDistance,
      northM: this.touchdown.northM + forward.north * this.rolloutDistance,
      upM: this.touchdown.upM,
    };
    if (
      distance(this.exitPath.sample(0).position, expectedExit) > 1e-6 ||
      Math.abs(
        headingDifference(this.exitPath.sample(0).headingTrueRad, this.heading),
      ) > 1e-6 ||
      this.exitPath.minimumRadiusM < config.type.minGroundTurnRadiusM ||
      !config.type.maxTaxiLateralAccelerationMps2 ||
      config.exitSpeedMps ** 2 / this.exitPath.minimumRadiusM >
        config.type.maxTaxiLateralAccelerationMps2 ||
      config.exitEdges.some(
        (edge) =>
          !edge.enabled ||
          edge.controlDomain !== 'GROUND' ||
          edge.conflictZoneIds.some((id) => id !== this.resourceId) ||
          config.exitSpeedMps > edge.maxGroundSpeedMps ||
          config.type.wingspanM > (edge.maxWingspanM ?? Infinity),
      )
    )
      throw new Error('Invalid arrival exit path or turning limits');
    const end = this.exitPath.sample(this.exitPath.lengthM).position;
    const endLateral = Math.abs(
      (end.eastM - strip.endpointA.eastM) * forward.north -
        (end.northM - strip.endpointA.northM) * forward.east,
    );
    if (
      endLateral <=
      strip.widthM / 2 +
        Math.hypot(config.type.lengthM / 2, config.type.wingspanM / 2)
    )
      throw new Error(
        'Arrival exit destination does not clear the full aircraft',
      );
    const brakingDistance = config.exitSpeedMps ** 2 / (2 * config.brakingMps2);
    if (this.exitPath.lengthM <= brakingDistance)
      throw new Error('Exit path too short to stop');
    this.exitCruiseSeconds =
      (this.exitPath.lengthM - brakingDistance) / config.exitSpeedMps;
    this.durationTicks =
      Math.ceil(
        (this.approachSeconds +
          this.rolloutSeconds +
          this.exitCruiseSeconds +
          config.exitSpeedMps / config.brakingMps2) /
          0.1,
      ) + 10;
    if (!Number.isSafeInteger(this.durationTicks))
      throw new Error('Invalid arrival time horizon');
    this.routeId = `arrival:exit:${config.aircraftId}`;
    this.landRequestId = `arrival:land:${config.aircraftId}`;
    this.enterRequestId = `arrival:enter:${config.aircraftId}`;
    this.sequencing = this.config.sequencing;
    if (!this.sequencing) {
      this.enter(world);
      return;
    }
    const { entryTick, holdingLegSeconds, separationM } = this.sequencing;
    assertTickCount(entryTick);
    if (
      !Number.isFinite(holdingLegSeconds) ||
      holdingLegSeconds < 0 ||
      !Number.isFinite(separationM) ||
      separationM <= 0 ||
      this.goAroundRadius + separationM >= -startAhead
    )
      throw new Error(
        'Arrival sequencing needs a holding pattern and spacing clear of the runway',
      );
    const halfTurnSeconds =
      (Math.PI * this.goAroundRadius) / config.type.modeledApproachSpeedMps;
    // Whole ticks per lap, so every lap ends exactly at the fix.
    this.holdingLapTicks = Math.ceil(
      (2 * (halfTurnSeconds + holdingLegSeconds)) / 0.1,
    );
    assertTickCount(entryTick + this.holdingLapTicks + this.durationTicks);
  }

  /** Create the aircraft at the approach fix. */
  private enter(world: WorldState): void {
    const config = this.config;
    this.entered = true;
    this.fixTick = world.tick;
    world.routes[this.routeId] = {
      id: this.routeId,
      aircraftId: config.aircraftId,
      edgeIds: config.exitEdges.map((edge) => edge.id),
      destinationNodeId: config.exitEdges.at(-1)!.toNodeId,
      createdTick: world.tick,
      validatedForAircraftTypeId: config.type.typeId,
    };
    Object.defineProperty(world.aircraft, config.aircraftId, {
      enumerable: true,
      writable: true,
      configurable: true,
      value: {
        id: config.aircraftId,
        callsign: config.callsign,
        aircraftTypeId: config.type.typeId,
        pose: {
          position: structuredClone(config.approachStart),
          headingTrueRad: this.heading,
          pitchRad: 0,
          rollRad: 0,
        },
        groundSpeedMps: config.type.modeledApproachSpeedMps,
        airSpeedMps: config.type.modeledApproachSpeedMps,
        verticalSpeedMps:
          -(config.approachStart.upM - this.touchdown.upM) /
          (this.approachSeconds - config.flareSeconds / 2),
        phase: 'APPROACH',
        phaseSinceTick: world.tick,
        flightMode: 'AIR',
        assignedRunwayDirectionId: config.runwayDirectionId,
        activeRouteId: this.routeId,
        activeRouteCursor: 0,
        activeClearanceIds: [],
        activeReservationIds: [],
        waitReason: 'NONE',
      },
    });
  }
  ownsRequest(id: string) {
    return id === this.landRequestId || id === this.enterRequestId;
  }
  prepare(world: WorldState): ResourceRequest[] {
    if (this.started || this.denied || this.done) return [];
    if (this.sequencing && !this.entered) {
      if (world.tick < this.sequencing.entryTick) return [];
      return [
        {
          id: this.enterRequestId,
          aircraftId: this.config.aircraftId,
          resourceIds: [this.sequencing.approachZoneId],
          requestedTick: this.sequencing.entryTick,
          startsTick: world.tick,
          endsTick: world.tick + this.holdingLapTicks,
          priority: -5,
          retainUntilReleased: true,
        },
      ];
    }
    // Landing is decided only at the fix, where the approach path begins.
    if (this.sequencing && world.tick !== this.fixTick + 1) return [];
    return [
      {
        id: this.landRequestId,
        aircraftId: this.config.aircraftId,
        resourceIds: this.sequencing
          ? [this.resourceId, this.sequencing.exitHoldZoneId]
          : [this.resourceId],
        requestedTick: world.tick,
        startsTick: world.tick,
        endsTick: world.tick + this.durationTicks,
        priority: -5,
        retainUntilReleased: true,
      },
    ];
  }
  accept(world: WorldState, decision: ResourceDecision, emit: Emit) {
    if (decision.requestId === this.enterRequestId) {
      this.acceptEntry(world, decision, emit);
      return;
    }
    const aircraft = world.aircraft[this.config.aircraftId]!;
    if (!decision.granted && this.sequencing) {
      const blocker = world.reservations[decision.blockingReservationId];
      const firstLap = this.holdingSinceTick === undefined;
      this.holdingSinceTick = this.fixTick;
      this.fixTick += this.holdingLapTicks;
      if (firstLap)
        this.phase(
          world,
          'ARRIVAL_SEQUENCING',
          'ARRIVAL_HOLDING_STARTED',
          emit,
        );
      emit({
        type: 'AIRCRAFT_HOLDING',
        aircraftId: aircraft.id,
        reasonCode:
          blocker?.resourceId === this.sequencing.exitHoldZoneId
            ? 'RUNWAY_EXIT_OCCUPIED'
            : 'RUNWAY_SLOT',
        details: { nextDecisionTick: this.fixTick + 1 },
      });
      aircraft.waitReason = 'RUNWAY_SLOT';
      return;
    }
    if (!decision.granted) {
      this.denied = true;
      delete aircraft.activeRouteId;
      delete aircraft.activeRouteCursor;
      this.phase(world, 'GO_AROUND', 'GO_AROUND_INITIATED', emit);
      aircraft.waitReason = 'RUNWAY_SLOT';
      return;
    }
    this.started = true;
    if (this.holdingSinceTick !== undefined) {
      this.phase(world, 'APPROACH', 'ARRIVAL_HOLDING_COMPLETED', emit);
      aircraft.waitReason = 'NONE';
      aircraft.pose.headingTrueRad = this.heading;
      aircraft.pose.rollRad = 0;
    }
    aircraft.activeReservationIds.push(
      ...decision.reservations.map((item) => item.id),
    );
    for (const reservation of decision.reservations)
      emit({
        type: 'RESERVATION_GRANTED',
        aircraftId: aircraft.id,
        resourceId: reservation.resourceId,
      });
    this.runway.authorizeLanding(
      world,
      aircraft,
      this.config.runwayDirectionId,
      this.durationTicks,
      decision.reservations,
      emit,
    );
    this.phase(world, 'FINAL', 'FINAL_APPROACH_STARTED', emit);
  }

  private acceptEntry(
    world: WorldState,
    decision: ResourceDecision,
    emit: Emit,
  ): void {
    const aircraftId = this.config.aircraftId;
    if (!decision.granted) {
      if (!this.entryDelayed)
        emit({
          type: 'ARRIVAL_ENTRY_DELAYED',
          aircraftId,
          reasonCode: 'APPROACH_FIX_OCCUPIED',
        });
      this.entryDelayed = true;
      return;
    }
    this.enter(world);
    world.aircraft[aircraftId]!.activeReservationIds =
      decision.reservations.map((item) => item.id);
    emit({ type: 'ARRIVAL_ENTERED', aircraftId, resourceId: this.physicalId });
    for (const reservation of decision.reservations)
      emit({
        type: 'RESERVATION_GRANTED',
        aircraftId,
        resourceId: reservation.resourceId,
      });
  }

  /** Level racetrack in right-hand turns, starting and ending exactly at the approach fix. */
  private moveInHolding(world: WorldState): void {
    if (this.holdingSinceTick === undefined) return;
    const aircraft = world.aircraft[this.config.aircraftId]!;
    const fix = this.config.approachStart,
      radius = this.goAroundRadius,
      speed = this.config.type.modeledApproachSpeedMps,
      halfTurn = (Math.PI * radius) / speed,
      leg = (this.holdingLapTicks * 0.1 - 2 * halfTurn) / 2,
      t = (world.tick - this.holdingSinceTick) * 0.1;
    let ahead = 0,
      right = 0,
      turned = 0,
      turning = false;
    if (world.tick < this.fixTick) {
      if (t < halfTurn) {
        turning = true;
        turned = (speed * t) / radius;
        ahead = radius * Math.sin(turned);
        right = radius * (1 - Math.cos(turned));
      } else if (t < halfTurn + leg) {
        turned = Math.PI;
        ahead = -speed * (t - halfTurn);
        right = 2 * radius;
      } else if (t < 2 * halfTurn + leg) {
        turning = true;
        turned = Math.PI + (speed * (t - halfTurn - leg)) / radius;
        ahead = -speed * leg + radius * Math.sin(turned);
        right = radius * (1 - Math.cos(turned));
      } else ahead = -speed * (2 * (halfTurn + leg) - t);
    }
    const forwardE = Math.sin(this.heading),
      forwardN = Math.cos(this.heading);
    aircraft.pose.position = {
      eastM: fix.eastM + ahead * forwardE + right * forwardN,
      northM: fix.northM + ahead * forwardN - right * forwardE,
      upM: fix.upM,
    };
    aircraft.pose.headingTrueRad = (this.heading + turned) % (2 * Math.PI);
    aircraft.pose.rollRad = turning ? this.config.goAround.bankAngleRad : 0;
    aircraft.verticalSpeedMps = 0;
  }

  /** Let the next arrival enter once this one is spaced beyond the pattern's reach. */
  private releaseApproachFix(
    aircraft: AircraftInstance,
    travelledM: number,
    arbiter: ResourceArbiter,
    emit: Emit,
  ): void {
    if (
      !this.sequencing ||
      this.approachReleased ||
      travelledM < this.goAroundRadius + this.sequencing.separationM
    )
      return;
    this.approachReleased = true;
    const released = arbiter.releaseRequest(this.enterRequestId);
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

  move(world: WorldState, arbiter: ResourceArbiter, emit: Emit) {
    if (this.done || !this.entered) return;
    const aircraft = world.aircraft[this.config.aircraftId]!;
    const c = this.config;
    const t = (world.tick - this.fixTick) * 0.1;
    if (this.denied) {
      // Climb straight before a speed/bank-derived half-circle outside the runway.
      const radius = this.goAroundRadius,
        speed = c.type.modeledApproachSpeedMps,
        straightSeconds = c.goAround.straightClimbSeconds,
        endSeconds = straightSeconds + (Math.PI * radius) / speed,
        elapsed = Math.min(t, endSeconds),
        straightDistance = speed * Math.min(elapsed, straightSeconds),
        angle = Math.min(
          Math.PI,
          (speed * Math.max(0, elapsed - straightSeconds)) / radius,
        );
      const forwardE = Math.sin(this.heading),
        forwardN = Math.cos(this.heading);
      const rightE = Math.cos(this.heading),
        rightN = -Math.sin(this.heading);
      aircraft.pose.position = {
        eastM:
          c.approachStart.eastM +
          straightDistance * forwardE +
          radius *
            (Math.sin(angle) * forwardE + (1 - Math.cos(angle)) * rightE),
        northM:
          c.approachStart.northM +
          straightDistance * forwardN +
          radius *
            (Math.sin(angle) * forwardN + (1 - Math.cos(angle)) * rightN),
        upM: c.approachStart.upM + c.type.modeledInitialClimbMps * elapsed,
      };
      aircraft.pose.headingTrueRad = this.heading + angle;
      aircraft.pose.rollRad =
        elapsed > straightSeconds ? c.goAround.bankAngleRad : 0;
      aircraft.verticalSpeedMps = c.type.modeledInitialClimbMps;
      if (t >= endSeconds) {
        this.phase(world, 'EXITED', 'FLIGHT_EXITED', emit);
        aircraft.waitReason = 'NONE';
        this.done = true;
      }
      return;
    }
    if (!this.started) {
      this.moveInHolding(world);
      return;
    }
    if (
      !this.runway.hasLandingClearance(
        world,
        aircraft,
        this.config.runwayDirectionId,
      ) ||
      !aircraft.activeReservationIds.some(
        (id) =>
          world.reservations[id]?.status === 'ACTIVE' &&
          world.reservations[id]?.resourceId === this.resourceId,
      )
    )
      throw new Error(
        'Arrival motion requires landing authority and physical runway protection',
      );
    const forwardE = Math.sin(this.heading),
      forwardN = Math.cos(this.heading);
    if (t < this.approachSeconds) {
      const remaining = this.approachSeconds - t,
        height = c.approachStart.upM - this.touchdown.upM,
        descentRate = height / (this.approachSeconds - c.flareSeconds / 2),
        flaring = remaining <= c.flareSeconds;
      aircraft.pose.position = {
        eastM:
          c.approachStart.eastM + forwardE * c.type.modeledApproachSpeedMps * t,
        northM:
          c.approachStart.northM +
          forwardN * c.type.modeledApproachSpeedMps * t,
        // Constant glide slope, then a quadratic flare continuous in height and vertical speed.
        upM:
          this.touchdown.upM +
          descentRate *
            (flaring
              ? remaining ** 2 / (2 * c.flareSeconds)
              : remaining - c.flareSeconds / 2),
      };
      aircraft.verticalSpeedMps =
        -descentRate * (flaring ? remaining / c.flareSeconds : 1);
      this.releaseApproachFix(
        aircraft,
        c.type.modeledApproachSpeedMps * t,
        arbiter,
        emit,
      );
      if (flaring && aircraft.phase === 'FINAL')
        this.phase(world, 'FLARE', 'FLARE_STARTED', emit);
      return;
    }
    if (aircraft.flightMode === 'AIR') {
      aircraft.flightMode = 'SURFACE';
      aircraft.airSpeedMps = 0;
      aircraft.verticalSpeedMps = 0;
      this.phase(world, 'ROLLOUT', 'TOUCHDOWN', emit);
    }
    const rollTime = t - this.approachSeconds;
    if (rollTime < this.rolloutSeconds) {
      const along =
        c.type.modeledApproachSpeedMps * rollTime -
        0.5 * c.brakingMps2 * rollTime ** 2;
      aircraft.pose.position = {
        eastM: this.touchdown.eastM + forwardE * along,
        northM: this.touchdown.northM + forwardN * along,
        upM: this.touchdown.upM,
      };
      aircraft.groundSpeedMps =
        c.type.modeledApproachSpeedMps - c.brakingMps2 * rollTime;
      return;
    }
    if (aircraft.phase === 'ROLLOUT')
      this.phase(world, 'RUNWAY_EXIT', 'RUNWAY_EXIT_STARTED', emit);
    const exitTime = rollTime - this.rolloutSeconds;
    const brakeTime = Math.max(
      0,
      Math.min(
        c.exitSpeedMps / c.brakingMps2,
        exitTime - this.exitCruiseSeconds,
      ),
    );
    const along = Math.min(
      this.exitPath.lengthM,
      Math.min(exitTime, this.exitCruiseSeconds) * c.exitSpeedMps +
        c.exitSpeedMps * brakeTime -
        0.5 * c.brakingMps2 * brakeTime ** 2,
    );
    const pose = this.exitPath.sample(along);
    aircraft.pose.position = pose.position;
    aircraft.pose.headingTrueRad = pose.headingTrueRad;
    aircraft.activeRouteCursor = pose.edgeIndex;
    aircraft.groundSpeedMps = Math.max(
      0,
      c.exitSpeedMps - c.brakingMps2 * brakeTime,
    );
    const lateral = Math.abs(
      (pose.position.eastM - this.touchdown.eastM) * forwardN -
        (pose.position.northM - this.touchdown.northM) * forwardE,
    );
    if (
      !this.vacated &&
      lateral >
        this.stripWidth / 2 +
          Math.hypot(c.type.lengthM / 2, c.type.wingspanM / 2)
    ) {
      this.vacated = true;
      emit({
        type: 'RUNWAY_VACATED',
        aircraftId: aircraft.id,
        resourceId: this.physicalId,
        reasonCode: 'BOUNDING_FOOTPRINT_CLEAR',
      });
    }
    if (exitTime < this.exitCruiseSeconds + c.exitSpeedMps / c.brakingMps2)
      return;
    if (!this.vacated)
      throw new Error('Cannot finish arrival before full runway clearance');
    aircraft.groundSpeedMps = 0;
    aircraft.waitReason = 'ROUTE_UNAVAILABLE';
    this.phase(world, 'TAXI_IN', 'ARRIVAL_SLICE_COMPLETED', emit);
    for (const id of aircraft.activeClearanceIds)
      world.clearances[id]!.status = 'COMPLETED';
    aircraft.activeClearanceIds = [];
    // A sequenced arrival keeps its occupied exit hold until ground control moves it on.
    const released = arbiter.releaseResources(this.landRequestId, [
      this.resourceId,
    ]);
    for (const reservation of released)
      emit({
        type: 'RESERVATION_RELEASED',
        aircraftId: aircraft.id,
        resourceId: reservation.resourceId,
      });
    aircraft.activeReservationIds = aircraft.activeReservationIds.filter(
      (id) => !released.some((item) => item.id === id),
    );
    this.done = true;
  }
  private phase(
    world: WorldState,
    phase: FlightPhase,
    event: string,
    emit: Emit,
  ) {
    const aircraft = world.aircraft[this.config.aircraftId]!;
    const allowed: Partial<Record<FlightPhase, FlightPhase[]>> = {
      APPROACH: ['FINAL', 'GO_AROUND', 'ARRIVAL_SEQUENCING'],
      ARRIVAL_SEQUENCING: ['APPROACH'],
      FINAL: ['FLARE'],
      FLARE: ['ROLLOUT'],
      ROLLOUT: ['RUNWAY_EXIT'],
      RUNWAY_EXIT: ['TAXI_IN'],
      GO_AROUND: ['EXITED'],
    };
    if (!allowed[aircraft.phase]?.includes(phase))
      throw new Error(
        `Invalid arrival transition ${aircraft.phase} -> ${phase}`,
      );
    aircraft.phase = phase;
    aircraft.phaseSinceTick = world.tick;
    emit({ type: event, aircraftId: aircraft.id, resourceId: this.physicalId });
  }
}
