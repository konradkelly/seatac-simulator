import type {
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
    const routeId = `arrival:exit:${config.aircraftId}`;
    world.routes[routeId] = {
      id: routeId,
      aircraftId: config.aircraftId,
      edgeIds: config.exitEdges.map((edge) => edge.id),
      destinationNodeId: config.exitEdges.at(-1)!.toNodeId,
      createdTick: 0,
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
        phaseSinceTick: 0,
        flightMode: 'AIR',
        assignedRunwayDirectionId: config.runwayDirectionId,
        activeRouteId: routeId,
        activeRouteCursor: 0,
        activeClearanceIds: [],
        activeReservationIds: [],
        waitReason: 'NONE',
      },
    });
  }
  ownsRequest(id: string) {
    return id === `arrival:land:${this.config.aircraftId}`;
  }
  prepare(world: WorldState): ResourceRequest[] {
    if (this.started || this.denied || this.done) return [];
    return [
      {
        id: `arrival:land:${this.config.aircraftId}`,
        aircraftId: this.config.aircraftId,
        resourceIds: [this.resourceId],
        requestedTick: world.tick,
        startsTick: world.tick,
        endsTick: world.tick + this.durationTicks,
        priority: -5,
        retainUntilReleased: true,
      },
    ];
  }
  accept(world: WorldState, decision: ResourceDecision, emit: Emit) {
    const aircraft = world.aircraft[this.config.aircraftId]!;
    if (!decision.granted) {
      this.denied = true;
      delete aircraft.activeRouteId;
      delete aircraft.activeRouteCursor;
      this.phase(world, 'GO_AROUND', 'GO_AROUND_INITIATED', emit);
      aircraft.waitReason = 'RUNWAY_SLOT';
      return;
    }
    this.started = true;
    aircraft.activeReservationIds = decision.reservations.map(
      (item) => item.id,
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
  move(world: WorldState, arbiter: ResourceArbiter, emit: Emit) {
    if (this.done) return;
    const aircraft = world.aircraft[this.config.aircraftId]!;
    const c = this.config;
    const t = world.tick * 0.1;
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
    if (!this.started) return;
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
    for (const reservation of arbiter.releaseRequest(
      `arrival:land:${aircraft.id}`,
    ))
      emit({
        type: 'RESERVATION_RELEASED',
        aircraftId: aircraft.id,
        resourceId: reservation.resourceId,
      });
    aircraft.activeReservationIds = [];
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
      APPROACH: ['FINAL', 'GO_AROUND'],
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
