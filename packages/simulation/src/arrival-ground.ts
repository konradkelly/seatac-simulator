import type {
  AircraftInstance,
  AircraftType,
  Clearance,
  ConflictZone,
  DomainEvent,
  RunwayPhysical,
  Stand,
  TaxiEdge,
  WorldState,
} from '../../../src/contracts.js';
import type { ArrivalConfiguration } from './arrival.js';
import type { SurfaceScenario } from './surface.js';
import type { ResourceDecision, ResourceRequest } from './resources.js';
import { ResourceArbiter, compareIds } from './resources.js';
import { assertTickCount } from './clock.js';
import { TaxiGraph } from './taxi-graph.js';
import { TaxiPath, distance, headingDifference } from './taxi-path.js';
import { createTaxiMotionProfile, sampleTaxiMotion } from './taxi-motion.js';
import type { TaxiMotionProfile } from './taxi-motion.js';
import {
  assertOutsideRunways,
  boundsAreSeparated,
  taxiEdgesBounds,
} from './surface-safety.js';

type Emit = (event: Omit<DomainEvent, 'id' | 'tick' | 'sequence'>) => void;
export interface ArrivalGroundConfiguration {
  stand: Stand;
  holdNodeId: string;
  rampBoundaryNodeId: string;
  groundHandoffTicks: number;
  rampHandoffTicks: number;
}
interface Leg {
  path: TaxiPath;
  profile: TaxiMotionProfile;
  edges: TaxiEdge[];
  destinationNodeId: string;
  action: 'TAXI' | 'RAMP_MOVE';
  issuer: 'GROUND' | 'RAMP';
}

/** Synthetic arrival handoff, whole-route reservation, and occupied-stand retention. */
export class ArrivalGroundController {
  private readonly config: ArrivalGroundConfiguration;
  private readonly aircraftId: string;
  private readonly ground: Leg;
  private readonly ramp: Leg;
  private readonly resources: string[];
  private readonly requestId: string;
  private stage:
    'WAIT_GROUND' | 'TAXI' | 'WAIT_RAMP' | 'RAMP' | 'PARKED' | undefined;
  private readyTick = 0;
  private startedTick = 0;
  private clearanceId = '';
  private readonly exitHoldZoneId: string | undefined;
  private readonly exitHoldRequestId: string;

  constructor(
    config: ArrivalGroundConfiguration,
    arrival: ArrivalConfiguration,
    surface: SurfaceScenario,
    zones: readonly ConflictZone[],
    runways: readonly RunwayPhysical[],
  ) {
    this.config = structuredClone(config);
    this.aircraftId = arrival.aircraftId;
    this.requestId = `arrival-ground:move:${this.aircraftId}`;
    this.exitHoldZoneId = arrival.sequencing?.exitHoldZoneId;
    this.exitHoldRequestId = `arrival:land:${this.aircraftId}`;
    assertTickCount(config.groundHandoffTicks);
    assertTickCount(config.rampHandoffTicks);
    if (!config.groundHandoffTicks || !config.rampHandoffTicks)
      throw new Error('Ground and ramp handoffs require a positive delay');
    const graph = new TaxiGraph(surface.nodes, surface.edges, zones);
    const standNode = graph.nodes.get(config.stand.entryNodeId);
    const zoneKinds = new Map(zones.map((zone) => [zone.id, zone.kind]));
    if (
      !config.stand.id ||
      graph.nodes.get(config.holdNodeId)?.kind !== 'HOLD_POSITION' ||
      graph.nodes.get(config.rampBoundaryNodeId)?.kind !== 'RAMP_BOUNDARY' ||
      standNode?.kind !== 'STAND' ||
      standNode.relatedStandId !== config.stand.id ||
      !Object.values(config.stand.parkingPosition).every(Number.isFinite) ||
      distance(standNode.position, config.stand.parkingPosition) > 1e-6 ||
      !Number.isFinite(config.stand.headingTrueRad) ||
      !Number.isFinite(config.stand.maxWingspanM) ||
      config.stand.maxWingspanM < arrival.type.wingspanM ||
      zoneKinds.get(config.stand.clearanceZoneId) !== 'STAND_CLEARANCE'
    )
      throw new Error('Invalid arrival stand or handoff nodes');
    this.ground = this.createLeg(
      graph,
      arrival.type,
      config.holdNodeId,
      config.rampBoundaryNodeId,
      'GROUND',
      zoneKinds,
    );
    this.ramp = this.createLeg(
      graph,
      arrival.type,
      config.rampBoundaryNodeId,
      config.stand.entryNodeId,
      'RAMP',
      zoneKinds,
    );
    const exitPath = new TaxiPath(arrival.exitEdges);
    const exit = exitPath.sample(exitPath.lengthM);
    const start = this.ground.path.sample(0),
      parked = this.ramp.path.sample(this.ramp.path.lengthM);
    if (
      distance(exit.position, start.position) > 1e-6 ||
      Math.abs(headingDifference(exit.headingTrueRad, start.headingTrueRad)) >
        1e-6 ||
      Math.abs(
        headingDifference(parked.headingTrueRad, config.stand.headingTrueRad),
      ) > 1e-6
    )
      throw new Error(
        'Arrival handoff and parking headings must connect without teleporting',
      );
    new TaxiPath([...this.ground.edges, ...this.ramp.edges]);
    assertOutsideRunways(
      [...this.ground.edges, ...this.ramp.edges],
      arrival.type,
      runways,
    );
    // The exit hold is released at the ramp boundary, after which another arrival may stop there.
    if (
      this.exitHoldZoneId &&
      !boundsAreSeparated(
        taxiEdgesBounds(this.ramp.edges),
        taxiEdgesBounds(arrival.exitEdges),
        Math.hypot(arrival.type.lengthM, arrival.type.wingspanM),
      )
    )
      throw new Error('Ramp route must stay clear of the runway exit hold');
    this.resources = [
      ...new Set(
        [...this.ground.edges, ...this.ramp.edges].flatMap((edge) => [
          ...edge.conflictZoneIds,
        ]),
      ),
    ].sort(compareIds);
    if (
      !this.resources.includes(config.stand.clearanceZoneId) ||
      this.resources.length < 2
    )
      throw new Error(
        'Arrival ground route must protect its lanes and destination stand',
      );
    assertTickCount(
      config.groundHandoffTicks +
        config.rampHandoffTicks +
        Math.ceil(
          (this.ground.profile.durationSeconds +
            this.ramp.profile.durationSeconds) /
            0.1,
        ) +
        3,
    );
  }

  private createLeg(
    graph: TaxiGraph,
    type: AircraftType,
    from: string,
    to: string,
    issuer: 'GROUND' | 'RAMP',
    zoneKinds: ReadonlyMap<string, ConflictZone['kind']>,
  ): Leg {
    const edges = graph.findRoute(from, to, type);
    if (
      !edges?.length ||
      edges.some(
        (edge) =>
          edge.controlDomain !== issuer ||
          [edge.fromNodeId, edge.toNodeId].some(
            (id) => graph.nodes.get(id)!.kind === 'RUNWAY_ENTRY',
          ) ||
          edge.conflictZoneIds.some(
            (id) =>
              zoneKinds.get(id) !== 'TAXILANE' &&
              !(issuer === 'RAMP' && id === this.config.stand.clearanceZoneId),
          ),
      )
    )
      throw new Error('No compatible scoped arrival ground/ramp route');
    const path = new TaxiPath(edges);
    if (
      !edges.some((edge) =>
        edge.conflictZoneIds.some((id) => zoneKinds.get(id) === 'TAXILANE'),
      )
    )
      throw new Error('Each arrival ground/ramp leg requires lane protection');
    if (
      path.minimumRadiusM < type.minGroundTurnRadiusM ||
      !type.maxTaxiLateralAccelerationMps2
    )
      throw new Error('Arrival ground route exceeds turning limits');
    const profile = createTaxiMotionProfile(
      path.lengthM,
      Math.min(
        type.taxiSpeedLimitMps,
        Math.sqrt(type.maxTaxiLateralAccelerationMps2 * path.minimumRadiusM),
        ...edges.map((edge) => edge.maxGroundSpeedMps),
      ),
      type.maxTaxiAccelerationMps2,
      type.maxGroundBrakingMps2,
    );
    if (!Number.isSafeInteger(Math.ceil(profile.durationSeconds / 0.1) + 2))
      throw new Error('Invalid arrival ground time horizon');
    return {
      path,
      profile,
      edges,
      destinationNodeId: to,
      issuer,
      action: issuer === 'GROUND' ? 'TAXI' : 'RAMP_MOVE',
    };
  }

  ownsRequest(id: string): boolean {
    return id === this.requestId;
  }

  prepare(world: WorldState, emit: Emit): ResourceRequest[] {
    const aircraft = world.aircraft[this.aircraftId]!;
    if (!this.stage) {
      if (aircraft.phase !== 'TAXI_IN' || aircraft.flightMode !== 'SURFACE')
        return [];
      if (
        aircraft.groundSpeedMps !== 0 ||
        aircraft.activeClearanceIds.length ||
        aircraft.activeReservationIds.some(
          (id) =>
            world.reservations[id]?.requestId !== this.exitHoldRequestId ||
            world.reservations[id]?.resourceId !== this.exitHoldZoneId,
        ) ||
        distance(aircraft.pose.position, this.ground.path.sample(0).position) >
          1e-6
      )
        throw new Error(
          'Ground handoff requires stopped aircraft clear of runway authority',
        );
      this.assertExitHold(world, aircraft);
      this.stage = 'WAIT_GROUND';
      this.readyTick = world.tick + this.config.groundHandoffTicks;
      this.assignRoute(world, aircraft, this.ground);
      aircraft.waitReason = 'CLEARANCE_REQUIRED';
      emit({ type: 'GROUND_HANDOFF_COMPLETED', aircraftId: aircraft.id });
    }
    if (world.tick < this.readyTick) return [];
    if (this.stage === 'WAIT_RAMP') {
      this.assertProtection(world, aircraft);
      this.start(world, aircraft, this.ramp, emit);
      this.stage = 'RAMP';
    }
    if (this.stage !== 'WAIT_GROUND') return [];
    return [
      {
        id: this.requestId,
        aircraftId: aircraft.id,
        resourceIds: this.resources,
        requestedTick: this.readyTick,
        startsTick: world.tick,
        endsTick:
          world.tick +
          Math.ceil(
            (this.ground.profile.durationSeconds +
              this.ramp.profile.durationSeconds) /
              0.1,
          ) +
          this.config.rampHandoffTicks +
          3,
        priority: 0,
        retainUntilReleased: true,
      },
    ];
  }

  accept(world: WorldState, decision: ResourceDecision, emit: Emit): void {
    const aircraft = world.aircraft[this.aircraftId]!;
    if (!decision.granted) {
      const blocker = world.reservations[decision.blockingReservationId];
      const reason =
        blocker?.resourceId === this.config.stand.clearanceZoneId
          ? 'STAND_UNAVAILABLE'
          : 'TAXI_SEGMENT_BUSY';
      if (aircraft.waitReason !== reason)
        emit({
          type: 'AIRCRAFT_HOLDING',
          aircraftId: aircraft.id,
          reasonCode: reason,
        });
      aircraft.waitReason = reason;
      return;
    }
    aircraft.activeReservationIds.push(
      ...decision.reservations.map((reservation) => reservation.id),
    );
    aircraft.assignedStandId = this.config.stand.id;
    for (const reservation of decision.reservations)
      emit({
        type: 'RESERVATION_GRANTED',
        aircraftId: aircraft.id,
        resourceId: reservation.resourceId,
      });
    emit({
      type: 'STAND_ASSIGNED',
      aircraftId: aircraft.id,
      resourceId: this.config.stand.id,
    });
    this.assertProtection(world, aircraft);
    this.start(world, aircraft, this.ground, emit);
    this.stage = 'TAXI';
  }

  private assignRoute(
    world: WorldState,
    aircraft: AircraftInstance,
    leg: Leg,
  ): void {
    const id = `arrival-ground:route:${leg.issuer}:${aircraft.id}`;
    world.routes[id] = {
      id,
      aircraftId: aircraft.id,
      edgeIds: leg.edges.map((edge) => edge.id),
      destinationNodeId: leg.destinationNodeId,
      createdTick: world.tick,
      validatedForAircraftTypeId: aircraft.aircraftTypeId,
    };
    aircraft.activeRouteId = id;
    aircraft.activeRouteCursor = 0;
  }

  private start(
    world: WorldState,
    aircraft: AircraftInstance,
    leg: Leg,
    emit: Emit,
  ): void {
    if (aircraft.groundSpeedMps !== 0 || aircraft.activeClearanceIds.length)
      throw new Error('Arrival taxi/ramp motion needs a stopped handoff');
    this.clearanceId = `arrival-ground:clearance:${leg.issuer}:${aircraft.id}`;
    world.clearances[this.clearanceId] = {
      id: this.clearanceId,
      aircraftId: aircraft.id,
      issuedBy: leg.issuer,
      action: leg.action,
      resourceId: aircraft.activeRouteId!,
      locationNodeId: leg.destinationNodeId,
      issuedTick: world.tick,
      expiresTick:
        world.tick + Math.ceil(leg.profile.durationSeconds / 0.1) + 2,
      status: 'ACTIVE',
    };
    aircraft.activeClearanceIds = [this.clearanceId];
    aircraft.waitReason = 'NONE';
    this.startedTick = world.tick;
    emit({
      type:
        leg.issuer === 'GROUND'
          ? 'TAXI_CLEARANCE_ISSUED'
          : 'RAMP_CLEARANCE_ISSUED',
      aircraftId: aircraft.id,
      resourceId: aircraft.activeRouteId!,
    });
    emit({
      type: leg.issuer === 'GROUND' ? 'TAXI_IN_STARTED' : 'RAMP_IN_STARTED',
      aircraftId: aircraft.id,
    });
  }

  private assertExitHold(world: WorldState, aircraft: AircraftInstance): void {
    if (
      this.exitHoldZoneId &&
      !aircraft.activeReservationIds.some((id) => {
        const item = world.reservations[id];
        return (
          item?.requestId === this.exitHoldRequestId &&
          item.resourceId === this.exitHoldZoneId &&
          item.aircraftId === aircraft.id &&
          item.status === 'ACTIVE'
        );
      })
    )
      throw new Error('Runway exit hold must stay protected while occupied');
  }

  private assertProtection(
    world: WorldState,
    aircraft: AircraftInstance,
  ): void {
    if (
      !this.resources.every((resourceId) =>
        aircraft.activeReservationIds.some((id) => {
          const reservation = world.reservations[id];
          return (
            reservation?.requestId === this.requestId &&
            reservation.resourceId === resourceId &&
            reservation.aircraftId === aircraft.id &&
            reservation.status === 'ACTIVE' &&
            reservation.startsTick <= world.tick &&
            reservation.releasePolicy === 'EXPLICIT'
          );
        }),
      )
    )
      throw new Error(
        'Arrival ground movement requires retained route and stand protection',
      );
  }

  move(world: WorldState, arbiter: ResourceArbiter, emit: Emit): void {
    if (this.stage !== 'TAXI' && this.stage !== 'RAMP') return;
    const aircraft = world.aircraft[this.aircraftId]!;
    const leg = this.stage === 'TAXI' ? this.ground : this.ramp;
    const clearance: Clearance | undefined = world.clearances[this.clearanceId];
    if (
      !clearance ||
      !aircraft.activeClearanceIds.includes(this.clearanceId) ||
      aircraft.assignedStandId !== this.config.stand.id ||
      clearance.status !== 'ACTIVE' ||
      clearance.action !== leg.action ||
      clearance.issuedBy !== leg.issuer ||
      clearance.aircraftId !== aircraft.id ||
      clearance.resourceId !== aircraft.activeRouteId ||
      clearance.locationNodeId !== leg.destinationNodeId ||
      clearance.issuedTick > world.tick ||
      clearance.expiresTick <= world.tick ||
      aircraft.flightMode !== 'SURFACE' ||
      aircraft.phase !== (this.stage === 'TAXI' ? 'TAXI_IN' : 'RAMP_IN')
    )
      throw new Error(
        'Arrival ground movement lacks scoped controller permission',
      );
    this.assertProtection(world, aircraft);
    if (this.stage === 'TAXI') this.assertExitHold(world, aircraft);
    const seconds = (world.tick - this.startedTick) * 0.1;
    const motion = sampleTaxiMotion(leg.profile, seconds),
      pose = leg.path.sample(motion.distanceM);
    aircraft.pose.position = pose.position;
    aircraft.pose.headingTrueRad = pose.headingTrueRad;
    aircraft.groundSpeedMps = motion.speedMps;
    aircraft.activeRouteCursor = pose.edgeIndex;
    if (seconds < leg.profile.durationSeconds) return;
    clearance.status = 'COMPLETED';
    aircraft.activeClearanceIds = [];
    if (this.stage === 'TAXI') {
      aircraft.phase = 'RAMP_IN';
      aircraft.phaseSinceTick = world.tick;
      aircraft.waitReason = 'CLEARANCE_REQUIRED';
      this.stage = 'WAIT_RAMP';
      this.readyTick = world.tick + this.config.rampHandoffTicks;
      this.assignRoute(world, aircraft, this.ramp);
      if (this.exitHoldZoneId) {
        const released = arbiter.releaseResources(this.exitHoldRequestId, [
          this.exitHoldZoneId,
        ]);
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
      emit({ type: 'RAMP_HANDOFF_COMPLETED', aircraftId: aircraft.id });
      return;
    }
    aircraft.phase = 'AT_STAND';
    aircraft.phaseSinceTick = world.tick;
    aircraft.flightMode = 'PARKED';
    aircraft.waitReason = 'NONE';
    delete aircraft.activeRouteId;
    delete aircraft.activeRouteCursor;
    for (const reservation of arbiter.releaseResources(
      this.requestId,
      this.resources.filter((id) => id !== this.config.stand.clearanceZoneId),
    ))
      emit({
        type: 'RESERVATION_RELEASED',
        aircraftId: aircraft.id,
        resourceId: reservation.resourceId,
      });
    aircraft.activeReservationIds = aircraft.activeReservationIds.filter(
      (id) =>
        world.reservations[id]!.resourceId ===
        this.config.stand.clearanceZoneId,
    );
    this.stage = 'PARKED';
    emit({
      type: 'AIRCRAFT_PARKED',
      aircraftId: aircraft.id,
      resourceId: this.config.stand.id,
    });
  }
}
