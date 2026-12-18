import type {
  AircraftInstance,
  AircraftType,
  ConflictZone,
  DomainEvent,
  RunwayDirection,
  TaxiEdge,
  WorldState,
} from '../../../src/contracts.js';
import type { ArrivalConfiguration } from './arrival.js';
import type { SurfaceScenario } from './surface.js';
import type { TurnaroundPushbackConfiguration } from './turnaround-pushback.js';
import type { RunwayConfiguration } from './runway.js';
import type { ResourceDecision, ResourceRequest } from './resources.js';
import { ResourceArbiter, compareIds } from './resources.js';
import { assertTickCount } from './clock.js';
import { TaxiGraph } from './taxi-graph.js';
import { TaxiPath, distance, headingDifference } from './taxi-path.js';
import {
  assertOutsideRunways,
  boundsAreSeparated,
  taxiEdgesBounds,
} from './surface-safety.js';
import { createTaxiMotionProfile, sampleTaxiMotion } from './taxi-motion.js';

type Emit = (event: Omit<DomainEvent, 'id' | 'tick' | 'sequence'>) => void;
export interface DepartureGroundConfiguration {
  rampBoundaryNodeId: string;
  holdNodeId: string;
  runwayDirectionId: string;
  /** Ground waypoint beyond all protected ramp geometry; its remaining route must never reenter. */
  releaseAfterNodeId: string;
  laneHalfWidthM: number;
  rampHandoffTicks: number;
  groundHandoffTicks: number;
}
interface Leg {
  edges: TaxiEdge[];
  path: TaxiPath;
  profile: ReturnType<typeof createTaxiMotionProfile>;
  issuer: 'RAMP' | 'GROUND';
  action: 'RAMP_MOVE' | 'TAXI';
  phase: 'RAMP_OUT' | 'TAXI_OUT';
}

/** Outbound ground movement: retain pushback occupancy while acquiring the complete outbound route. */
export class DepartureGroundController {
  private readonly config: DepartureGroundConfiguration;
  private readonly aircraftId: string;
  private readonly direction: RunwayDirection;
  private readonly ramp: Leg;
  private readonly ground: Leg;
  private readonly inheritedResources: string[];
  private readonly rampResources: string[];
  private readonly groundResources: string[];
  private readonly resources: string[];
  private readonly protectedBounds: ReturnType<typeof taxiEdgesBounds>;
  private readonly clearanceMarginM: number;
  private readonly releaseDistanceM: number;
  private readonly requestId: string;
  private readonly parentRequestId: string;
  private stage:
    'WAIT_RAMP' | 'RAMP' | 'WAIT_GROUND' | 'GROUND' | 'HOLD' | undefined;
  private readyTick = 0;
  private startedTick = 0;
  private rampReleased = false;

  constructor(
    config: DepartureGroundConfiguration,
    arrival: ArrivalConfiguration,
    pushback: TurnaroundPushbackConfiguration,
    surface: SurfaceScenario,
    zones: readonly ConflictZone[],
    runways: RunwayConfiguration,
  ) {
    this.config = structuredClone(config);
    this.aircraftId = arrival.aircraftId;
    this.requestId = `departure-ground:move:${arrival.aircraftId}`;
    this.parentRequestId = `pushback:move:${arrival.aircraftId}`;
    for (const ticks of [config.rampHandoffTicks, config.groundHandoffTicks]) {
      assertTickCount(ticks);
      if (!ticks)
        throw new Error('Departure handoffs require a positive delay');
    }
    if (!Number.isFinite(config.laneHalfWidthM) || config.laneHalfWidthM <= 0)
      throw new Error('Departure lane envelope must be finite and positive');
    const graph = new TaxiGraph(surface.nodes, surface.edges, zones);
    const direction = runways.directions.find(
      (item) => item.id === config.runwayDirectionId,
    );
    const hold = graph.nodes.get(config.holdNodeId);
    if (
      !direction ||
      hold?.kind !== 'HOLD_POSITION' ||
      hold.relatedRunwayId !== direction.physicalRunwayId ||
      graph.nodes.get(config.rampBoundaryNodeId)?.kind !== 'RAMP_BOUNDARY'
    )
      throw new Error('Departure needs a runway-scoped hold and ramp boundary');
    this.direction = structuredClone(direction);
    const pushbackEdges = pushback.pushbackEdgeIds.map((id) =>
      surface.edges.find((edge) => edge.id === id)!,
    );
    if (!pushbackEdges.length || pushbackEdges.some((edge) => !edge))
      throw new Error('Departure requires a complete pushback template');
    const startNode = graph.nodes.get(pushbackEdges.at(-1)!.toNodeId)!;
    if (startNode.kind !== 'PUSHBACK_END')
      throw new Error('Departure must start at pushback end');
    this.ramp = this.createLeg(
      graph,
      arrival.type,
      startNode.id,
      config.rampBoundaryNodeId,
      'RAMP',
      zones,
    );
    this.ground = this.createLeg(
      graph,
      arrival.type,
      config.rampBoundaryNodeId,
      config.holdNodeId,
      'GROUND',
      zones,
    );
    if (
      Math.abs(
        headingDifference(
          this.ramp.path.sample(0).headingTrueRad,
          pushback.endHeadingTrueRad,
        ),
      ) > 1e-6
    )
      throw new Error('Departure must start forward without a heading reset');
    new TaxiPath([...this.ramp.edges, ...this.ground.edges]);
    assertOutsideRunways(
      [...this.ramp.edges, ...this.ground.edges],
      arrival.type,
      runways.physicalRunways,
    );
    this.inheritedResources = resourceIds(pushbackEdges);
    this.rampResources = resourceIds(this.ramp.edges);
    this.groundResources = resourceIds(this.ground.edges);
    this.resources = resourceIds([...this.ramp.edges, ...this.ground.edges]);
    if (
      this.resources.some((id) => this.inheritedResources.includes(id)) ||
      this.rampResources.some((id) => this.groundResources.includes(id))
    )
      throw new Error(
        'Outbound legs require distinct resources for safe partial release',
      );
    // Model the overlapping ramp as incompatible with every inherited lane/corridor.
    const zoneMap = new Map(zones.map((zone) => [zone.id, zone]));
    const conflicts = (a: string, b: string) =>
      zoneMap.get(a)!.incompatibleWith.includes(b) ||
      zoneMap.get(b)!.incompatibleWith.includes(a);
    if (
      this.inheritedResources.some(
        (id) => !this.rampResources.some((other) => conflicts(id, other)),
      ) ||
      !this.rampResources.some((id) =>
        this.groundResources.some((other) => conflicts(id, other)),
      )
    )
      throw new Error(
        'Departure handoff lanes must declare their overlapping protection',
      );
    this.protectedBounds = taxiEdgesBounds([
      ...surface.edges.filter((edge) =>
        edge.conflictZoneIds.some((id) => this.inheritedResources.includes(id)),
      ),
      ...this.ramp.edges,
    ]);
    this.clearanceMarginM =
      config.laneHalfWidthM +
      Math.hypot(arrival.type.lengthM / 2, arrival.type.wingspanM / 2);
    const releaseIndex = this.ground.edges.findIndex(
      (edge) => edge.toNodeId === config.releaseAfterNodeId,
    );
    const suffix = this.ground.edges.slice(releaseIndex + 1);
    if (
      releaseIndex < 0 ||
      !suffix.length ||
      !suffix.every((edge) =>
        boundsAreSeparated(
          taxiEdgesBounds([edge]),
          this.protectedBounds,
          this.clearanceMarginM,
        ),
      )
    )
      throw new Error(
        'Ramp release requires the full remaining ground path outside its protected envelope',
      );
    this.releaseDistanceM = this.ground.edges
      .slice(0, releaseIndex + 1)
      .reduce((sum, edge) => sum + edge.lengthM, 0);
    assertTickCount(this.durationTicks + config.rampHandoffTicks);
  }

  private createLeg(
    graph: TaxiGraph,
    type: AircraftType,
    from: string,
    to: string,
    issuer: 'RAMP' | 'GROUND',
    zones: readonly ConflictZone[],
  ): Leg {
    const edges = graph.findRoute(from, to, type);
    const zoneKinds = new Map(zones.map((zone) => [zone.id, zone.kind]));
    if (
      !edges?.length ||
      edges.some(
        (edge) =>
          edge.controlDomain !== issuer ||
          !edge.conflictZoneIds.length ||
          edge.conflictZoneIds.some((id) => zoneKinds.get(id) !== 'TAXILANE') ||
          [edge.fromNodeId, edge.toNodeId].some(
            (id) => graph.nodes.get(id)!.kind === 'RUNWAY_ENTRY',
          ),
      )
    )
      throw new Error(
        'No compatible protected departure leg within controller scope',
      );
    const path = new TaxiPath(edges),
      lateral = type.maxTaxiLateralAccelerationMps2;
    if (!lateral || path.minimumRadiusM < type.minGroundTurnRadiusM)
      throw new Error('Departure route exceeds aircraft turn limits');
    return {
      edges,
      path,
      issuer,
      action: issuer === 'RAMP' ? 'RAMP_MOVE' : 'TAXI',
      phase: issuer === 'RAMP' ? 'RAMP_OUT' : 'TAXI_OUT',
      profile: createTaxiMotionProfile(
        path.lengthM,
        Math.min(
          type.taxiSpeedLimitMps,
          Math.sqrt(lateral * path.minimumRadiusM),
          ...edges.map((edge) => edge.maxGroundSpeedMps),
        ),
        type.maxTaxiAccelerationMps2,
        type.maxGroundBrakingMps2,
      ),
    };
  }
  private get durationTicks(): number {
    return (
      Math.ceil(
        (this.ramp.profile.durationSeconds +
          this.ground.profile.durationSeconds) /
          0.1,
      ) +
      this.config.groundHandoffTicks +
      4
    );
  }
  ownsRequest(id: string): boolean {
    return id === this.requestId;
  }

  prepare(world: WorldState, emit: Emit): ResourceRequest[] {
    const aircraft = world.aircraft[this.aircraftId]!;
    if (!this.stage) {
      if (
        aircraft.phase !== 'RAMP_OUT' ||
        aircraft.pushbackStatus !== 'COMPLETE'
      )
        return [];
      this.assertStopped(aircraft, this.ramp);
      if (aircraft.assignedStandId || aircraft.activeRouteId)
        throw new Error(
          'Departure handoff requires completed pushback and stand release',
        );
      this.assertClaims(
        world,
        aircraft,
        this.parentRequestId,
        this.inheritedResources,
      );
      this.stage = 'WAIT_RAMP';
      this.readyTick = world.tick + this.config.rampHandoffTicks;
      aircraft.assignedRunwayDirectionId = this.direction.id;
      aircraft.waitReason = 'CLEARANCE_REQUIRED';
      this.assignRoute(world, aircraft, this.ramp);
      emit({ type: 'DEPARTURE_RAMP_HANDOFF', aircraftId: aircraft.id });
      emit({
        type: 'DEPARTURE_RUNWAY_ASSIGNED',
        aircraftId: aircraft.id,
        resourceId: this.direction.physicalRunwayId,
        details: { directionId: this.direction.id },
      });
    }
    if (this.stage === 'WAIT_RAMP') {
      this.assertStopped(aircraft, this.ramp);
      this.assertClaims(
        world,
        aircraft,
        this.parentRequestId,
        this.inheritedResources,
      );
      if (world.tick < this.readyTick) return [];
      return [
        {
          id: this.requestId,
          aircraftId: aircraft.id,
          resourceIds: this.resources,
          continuesRequestId: this.parentRequestId,
          requestedTick: this.readyTick,
          startsTick: world.tick,
          endsTick: world.tick + this.durationTicks,
          priority: 0,
          retainUntilReleased: true,
        },
      ];
    }
    if (this.stage === 'WAIT_GROUND' && world.tick >= this.readyTick) {
      this.assertProtection(world, aircraft);
      this.start(world, aircraft, this.ground, emit);
      this.stage = 'GROUND';
    }
    return [];
  }

  accept(world: WorldState, decision: ResourceDecision, emit: Emit): void {
    const aircraft = world.aircraft[this.aircraftId]!;
    if (
      this.stage !== 'WAIT_RAMP' ||
      decision.requestId !== this.requestId ||
      world.tick < this.readyTick
    )
      throw new Error('Unexpected departure resource decision');
    this.assertStopped(aircraft, this.ramp);
    if (!decision.granted) {
      if (aircraft.waitReason !== 'TAXI_SEGMENT_BUSY')
        emit({
          type: 'AIRCRAFT_HOLDING',
          aircraftId: aircraft.id,
          reasonCode: 'TAXI_SEGMENT_BUSY',
        });
      aircraft.waitReason = 'TAXI_SEGMENT_BUSY';
      return;
    }
    aircraft.activeReservationIds.push(
      ...decision.reservations.map((item) => item.id),
    );
    this.assertProtection(world, aircraft);
    for (const reservation of decision.reservations)
      emit({
        type: 'RESERVATION_GRANTED',
        aircraftId: aircraft.id,
        resourceId: reservation.resourceId,
      });
    this.start(world, aircraft, this.ramp, emit);
    this.stage = 'RAMP';
  }
  private routeId(leg: Leg): string {
    return `departure-ground:route:${leg.issuer}:${this.aircraftId}`;
  }
  private clearanceId(leg: Leg): string {
    return `departure-ground:clearance:${leg.issuer}:${this.aircraftId}`;
  }
  private assignRoute(
    world: WorldState,
    aircraft: AircraftInstance,
    leg: Leg,
  ): void {
    const id = this.routeId(leg);
    world.routes[id] = {
      id,
      aircraftId: aircraft.id,
      edgeIds: leg.edges.map((edge) => edge.id),
      destinationNodeId: leg.edges.at(-1)!.toNodeId,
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
    this.assertStopped(aircraft, leg);
    if (aircraft.activeRouteId !== this.routeId(leg))
      throw new Error('Departure permission requires its assigned route');
    const id = this.clearanceId(leg);
    world.clearances[id] = {
      id,
      aircraftId: aircraft.id,
      action: leg.action,
      issuedBy: leg.issuer,
      resourceId: this.routeId(leg),
      locationNodeId: leg.edges.at(-1)!.toNodeId,
      issuedTick: world.tick,
      expiresTick:
        world.tick + Math.ceil(leg.profile.durationSeconds / 0.1) + 2,
      status: 'ACTIVE',
    };
    aircraft.activeClearanceIds = [id];
    aircraft.waitReason = 'NONE';
    this.startedTick = world.tick;
    emit({
      type: leg.issuer === 'RAMP' ? 'RAMP_OUT_CLEARED' : 'TAXI_OUT_CLEARED',
      aircraftId: aircraft.id,
      resourceId: this.routeId(leg),
    });
    emit({
      type: leg.issuer === 'RAMP' ? 'RAMP_OUT_STARTED' : 'TAXI_OUT_STARTED',
      aircraftId: aircraft.id,
    });
  }
  private assertStopped(aircraft: AircraftInstance, leg: Leg): void {
    const start = leg.path.sample(0);
    if (
      aircraft.groundSpeedMps !== 0 ||
      aircraft.airSpeedMps !== 0 ||
      aircraft.verticalSpeedMps !== 0 ||
      aircraft.flightMode !== 'SURFACE' ||
      aircraft.phase !== leg.phase ||
      aircraft.activeClearanceIds.length ||
      aircraft.pushbackStatus !== 'COMPLETE' ||
      distance(aircraft.pose.position, start.position) > 1e-6 ||
      Math.abs(
        headingDifference(aircraft.pose.headingTrueRad, start.headingTrueRad),
      ) > 1e-6
    )
      throw new Error(
        'Departure leg requires a stopped, aligned, tug-free handoff',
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
            item.resourceId === resourceId &&
            item.aircraftId === aircraft.id &&
            item.status === 'ACTIVE' &&
            item.releasePolicy === 'EXPLICIT' &&
            item.startsTick <= world.tick
          );
        }),
      )
    )
      throw new Error(
        'Departure requires complete retained movement protection',
      );
  }
  private assertProtection(
    world: WorldState,
    aircraft: AircraftInstance,
  ): void {
    if (!this.rampReleased)
      this.assertClaims(
        world,
        aircraft,
        this.parentRequestId,
        this.inheritedResources,
      );
    this.assertClaims(
      world,
      aircraft,
      this.requestId,
      this.rampReleased ? this.groundResources : this.resources,
    );
  }

  move(world: WorldState, arbiter: ResourceArbiter, emit: Emit): void {
    if (this.stage !== 'RAMP' && this.stage !== 'GROUND') return;
    const aircraft = world.aircraft[this.aircraftId]!,
      leg = this.stage === 'RAMP' ? this.ramp : this.ground;
    const id = this.clearanceId(leg),
      clearance = world.clearances[id];
    if (
      clearance?.status !== 'ACTIVE' ||
      clearance.action !== leg.action ||
      clearance.issuedBy !== leg.issuer ||
      clearance.aircraftId !== aircraft.id ||
      clearance.resourceId !== this.routeId(leg) ||
      clearance.locationNodeId !== leg.edges.at(-1)!.toNodeId ||
      clearance.issuedTick > world.tick ||
      clearance.expiresTick <= world.tick ||
      !aircraft.activeClearanceIds.includes(id) ||
      aircraft.activeRouteId !== this.routeId(leg) ||
      aircraft.phase !== leg.phase ||
      aircraft.flightMode !== 'SURFACE' ||
      aircraft.pushbackStatus !== 'COMPLETE' ||
      aircraft.assignedRunwayDirectionId !== this.direction.id
    )
      throw new Error('Departure movement lacks scoped controller permission');
    this.assertProtection(world, aircraft);
    const seconds = (world.tick - this.startedTick) * 0.1,
      motion = sampleTaxiMotion(leg.profile, seconds),
      pose = leg.path.sample(motion.distanceM);
    aircraft.pose.position = pose.position;
    aircraft.pose.headingTrueRad = pose.headingTrueRad;
    aircraft.groundSpeedMps = motion.speedMps;
    aircraft.activeRouteCursor = pose.edgeIndex;
    if (
      this.stage === 'GROUND' &&
      !this.rampReleased &&
      motion.distanceM >= this.releaseDistanceM
    ) {
      const { eastM, northM } = pose.position;
      if (
        !boundsAreSeparated(
          {
            minEastM: eastM,
            maxEastM: eastM,
            minNorthM: northM,
            maxNorthM: northM,
          },
          this.protectedBounds,
          this.clearanceMarginM,
        )
      )
        throw new Error(
          'Cannot release ramp protection before full aircraft clearance',
        );
      const released = [
        ...arbiter.releaseResources(
          this.parentRequestId,
          this.inheritedResources,
        ),
        ...arbiter.releaseResources(this.requestId, this.rampResources),
      ];
      const releasedIds = new Set(released.map((item) => item.id));
      aircraft.activeReservationIds = aircraft.activeReservationIds.filter(
        (item) => !releasedIds.has(item),
      );
      this.rampReleased = true;
      for (const item of released)
        emit({
          type: 'RESERVATION_RELEASED',
          aircraftId: aircraft.id,
          resourceId: item.resourceId,
        });
      emit({
        type: 'DEPARTURE_RAMP_VACATED',
        aircraftId: aircraft.id,
        details: { fullFootprintClear: true },
      });
    }
    if (seconds < leg.profile.durationSeconds) return;
    clearance.status = 'COMPLETED';
    aircraft.activeClearanceIds = [];
    if (this.stage === 'RAMP') {
      aircraft.phase = 'TAXI_OUT';
      aircraft.phaseSinceTick = world.tick;
      aircraft.waitReason = 'CLEARANCE_REQUIRED';
      this.stage = 'WAIT_GROUND';
      this.readyTick = world.tick + this.config.groundHandoffTicks;
      this.assignRoute(world, aircraft, this.ground);
      emit({ type: 'DEPARTURE_GROUND_HANDOFF', aircraftId: aircraft.id });
      return;
    }
    if (!this.rampReleased)
      throw new Error('Departure hold reached without clearing the ramp');
    aircraft.phase = 'HOLD_SHORT';
    aircraft.phaseSinceTick = world.tick;
    aircraft.waitReason = 'RUNWAY_SLOT';
    delete aircraft.activeRouteId;
    delete aircraft.activeRouteCursor;
    this.stage = 'HOLD';
    emit({
      type: 'DEPARTURE_HOLD_SHORT',
      aircraftId: aircraft.id,
      resourceId: this.direction.physicalRunwayId,
      reasonCode: 'RUNWAY_ENTRY_NOT_AUTHORIZED',
    });
  }
}

function resourceIds(edges: readonly TaxiEdge[]): string[] {
  return [...new Set(edges.flatMap((edge) => [...edge.conflictZoneIds]))].sort(
    compareIds,
  );
}
