import type {
  AircraftInstance,
  ConflictZone,
  DomainEvent,
  RunwayPhysical,
  TaxiEdge,
  TurnaroundTaskDefinition,
  WorldState,
} from '../../../src/contracts.js';
import type { ArrivalConfiguration } from './arrival.js';
import type { ArrivalGroundConfiguration } from './arrival-ground.js';
import type { SurfaceScenario } from './surface.js';
import type { ResourceDecision, ResourceRequest } from './resources.js';
import { ResourceArbiter, compareIds } from './resources.js';
import { assertTickCount } from './clock.js';
import { TaxiGraph } from './taxi-graph.js';
import { TaxiPath, distance, headingDifference } from './taxi-path.js';
import { assertOutsideRunways } from './surface-safety.js';
import { createTaxiMotionProfile, sampleTaxiMotion } from './taxi-motion.js';
import { createTurnaroundTasks, advanceTurnaroundTasks } from './turnaround.js';

type Emit = (event: Omit<DomainEvent, 'id' | 'tick' | 'sequence'>) => void;
export interface TurnaroundPushbackConfiguration {
  tasks: readonly TurnaroundTaskDefinition[];
  pushbackEdgeIds: readonly string[];
  endHeadingTrueRad: number;
  /** Synthetic circular stand area; release requires the full aircraft outside. */
  standClearanceRadiusM: number;
  speedMps: number;
  accelerationMps2: number;
  brakingMps2: number;
  rampHandoffTicks: number;
  tugAttachTicks: number;
  tugDisconnectTicks: number;
}
type Stage =
  'SERVICING' | 'WAITING' | 'ATTACHING' | 'PUSHING' | 'DISCONNECTING' | 'DONE';

/** One isolated arrival continues through services and a stand-specific reverse tug path. */
export class TurnaroundPushbackController {
  private readonly config: TurnaroundPushbackConfiguration;
  private readonly stand: ArrivalGroundConfiguration['stand'];
  private readonly aircraftId: string;
  private readonly edges: TaxiEdge[];
  private readonly path: TaxiPath;
  private readonly profile: ReturnType<typeof createTaxiMotionProfile>;
  private readonly resources: string[];
  private readonly requestId: string;
  private readonly clearanceId: string;
  private readonly routeId: string;
  private readonly templateTasks: ReturnType<typeof createTurnaroundTasks>;
  private stage: Stage | undefined;
  private readyTick = 0;
  private startedTick = 0;
  private standRequestId = '';

  constructor(
    config: TurnaroundPushbackConfiguration,
    arrival: ArrivalConfiguration,
    ground: ArrivalGroundConfiguration,
    surface: SurfaceScenario,
    zones: readonly ConflictZone[],
    runways: readonly RunwayPhysical[],
  ) {
    this.config = structuredClone(config);
    this.stand = structuredClone(ground.stand);
    this.aircraftId = arrival.aircraftId;
    this.requestId = `pushback:move:${arrival.aircraftId}`;
    this.clearanceId = `pushback:clearance:${arrival.aircraftId}`;
    this.routeId = `pushback:route:${arrival.aircraftId}`;
    this.templateTasks = createTurnaroundTasks(config.tasks);
    for (const ticks of [
      config.rampHandoffTicks,
      config.tugAttachTicks,
      config.tugDisconnectTicks,
    ]) {
      assertTickCount(ticks);
      if (!ticks)
        throw new Error('Pushback handoff and tug delays must be positive');
    }
    if (
      ![
        config.speedMps,
        config.accelerationMps2,
        config.brakingMps2,
        config.standClearanceRadiusM,
      ].every((value) => Number.isFinite(value) && value > 0) ||
      !Number.isFinite(config.endHeadingTrueRad) ||
      config.speedMps > arrival.type.taxiSpeedLimitMps ||
      config.accelerationMps2 > arrival.type.maxTaxiAccelerationMps2 ||
      config.brakingMps2 > arrival.type.maxGroundBrakingMps2
    )
      throw new Error('Invalid pushback performance or stand clearance');
    const graph = new TaxiGraph(surface.nodes, surface.edges, zones);
    if (
      !config.pushbackEdgeIds.length ||
      new Set(config.pushbackEdgeIds).size !== config.pushbackEdgeIds.length
    )
      throw new Error('Pushback requires a unique ordered edge template');
    this.edges = config.pushbackEdgeIds.map((id) => {
      const edge = surface.edges.find((item) => item.id === id);
      if (
        !edge ||
        !edge.enabled ||
        edge.controlDomain !== 'RAMP' ||
        (edge.maxWingspanM !== undefined &&
          edge.maxWingspanM < arrival.type.wingspanM) ||
        (edge.minTurnRadiusM !== undefined &&
          edge.minTurnRadiusM < arrival.type.minGroundTurnRadiusM)
      )
        throw new Error('No compatible pushback template');
      return structuredClone(edge);
    });
    const nodes = [
      this.edges[0]!.fromNodeId,
      ...this.edges.map((edge) => edge.toNodeId),
    ];
    if (
      nodes[0] !== this.stand.entryNodeId ||
      graph.nodes.get(nodes.at(-1)!)?.kind !== 'PUSHBACK_END' ||
      nodes.length !== this.stand.pushbackPathNodeIds.length ||
      nodes.some((id, index) => id !== this.stand.pushbackPathNodeIds[index]) ||
      this.edges.some((edge, index) => edge.fromNodeId !== nodes[index]) ||
      nodes.some((id) => graph.nodes.get(id)?.kind === 'RUNWAY_ENTRY')
    )
      throw new Error(
        'Pushback must follow the stand template to a taxi-ready node',
      );
    this.path = new TaxiPath(this.edges);
    const start = this.path.sample(0),
      end = this.path.sample(this.path.lengthM);
    if (
      distance(start.position, this.stand.parkingPosition) > 1e-6 ||
      Math.abs(
        headingDifference(
          start.headingTrueRad + Math.PI,
          this.stand.headingTrueRad,
        ),
      ) > 1e-6 ||
      Math.abs(
        headingDifference(
          end.headingTrueRad + Math.PI,
          config.endHeadingTrueRad,
        ),
      ) > 1e-6 ||
      distance(end.position, this.stand.parkingPosition) <=
        config.standClearanceRadiusM +
          Math.hypot(arrival.type.lengthM / 2, arrival.type.wingspanM / 2)
    )
      throw new Error(
        'Pushback poses must connect in reverse and stop fully clear of stand',
      );
    const lateral = arrival.type.maxTaxiLateralAccelerationMps2;
    if (
      !lateral ||
      this.path.minimumRadiusM < arrival.type.minGroundTurnRadiusM
    )
      throw new Error('Pushback exceeds aircraft turning limits');
    assertOutsideRunways(this.edges, arrival.type, runways);
    const zoneMap = new Map(zones.map((zone) => [zone.id, zone]));
    if (
      this.edges.some(
        (edge) =>
          !edge.conflictZoneIds.some(
            (id) => zoneMap.get(id)?.kind === 'PUSHBACK_CORRIDOR',
          ),
      )
    )
      throw new Error('Every pushback edge requires corridor protection');
    this.resources = [
      ...new Set(this.edges.flatMap((edge) => [...edge.conflictZoneIds])),
    ].sort(compareIds);
    if (
      this.resources.some((id) => {
        const zone = zoneMap.get(id)!;
        return (
          !['PUSHBACK_CORRIDOR', 'TAXILANE'].includes(zone.kind) ||
          zone.incompatibleWith.includes(this.stand.clearanceZoneId) ||
          zoneMap.get(this.stand.clearanceZoneId)!.incompatibleWith.includes(id)
        );
      })
    )
      throw new Error(
        'Pushback protection must coexist with retained stand ownership',
      );
    this.profile = createTaxiMotionProfile(
      this.path.lengthM,
      Math.min(
        config.speedMps,
        Math.sqrt(lateral * this.path.minimumRadiusM),
        ...this.edges.map((edge) => edge.maxGroundSpeedMps),
      ),
      config.accelerationMps2,
      config.brakingMps2,
    );
    assertTickCount(
      this.durationTicks +
        config.rampHandoffTicks +
        config.tasks.reduce((sum, task) => sum + task.durationTicks, 0),
    );
  }

  private get durationTicks(): number {
    return (
      this.config.tugAttachTicks +
      Math.ceil(this.profile.durationSeconds / 0.1) +
      this.config.tugDisconnectTicks +
      3
    );
  }

  ownsRequest(id: string): boolean {
    return id === this.requestId;
  }

  prepare(world: WorldState, emit: Emit): ResourceRequest[] {
    const aircraft = world.aircraft[this.aircraftId]!;
    if (this.stage === 'DONE') return [];
    if (!this.stage) {
      if (aircraft.phase !== 'AT_STAND') return [];
      this.assertParked(aircraft);
      const standClaim = aircraft.activeReservationIds
        .map((id) => world.reservations[id])
        .find((item) => item?.resourceId === this.stand.clearanceZoneId);
      this.standRequestId = standClaim?.requestId ?? '';
      this.assertStand(world, aircraft);
      aircraft.turnaroundTasks = structuredClone(this.templateTasks);
      aircraft.phase = 'TURNAROUND';
      aircraft.phaseSinceTick = world.tick;
      aircraft.waitReason = 'SERVICE_INCOMPLETE';
      this.stage = 'SERVICING';
      emit({
        type: 'TURNAROUND_STARTED',
        aircraftId: aircraft.id,
        resourceId: this.stand.id,
      });
    }
    this.assertStand(world, aircraft);
    if (this.stage === 'SERVICING') {
      this.assertParked(aircraft);
      if (aircraft.phase !== 'TURNAROUND')
        throw new Error('Service requires turnaround phase');
      const done = advanceTurnaroundTasks(
        aircraft.turnaroundTasks!,
        world.tick,
        (task) =>
          emit({
            type: `SERVICE_TASK_${task.status === 'ACTIVE' ? 'STARTED' : 'COMPLETED'}`,
            aircraftId: aircraft.id,
            details: { taskId: task.id, taskLabel: task.label },
          }),
      );
      if (!done) return [];
      this.stage = 'WAITING';
      this.readyTick = world.tick + this.config.rampHandoffTicks;
      aircraft.phase = 'READY_FOR_PUSHBACK';
      aircraft.phaseSinceTick = world.tick;
      aircraft.waitReason = 'CLEARANCE_REQUIRED';
      aircraft.pushbackStatus = 'WAITING';
      emit({ type: 'AIRCRAFT_READY', aircraftId: aircraft.id });
    }
    if (this.stage !== 'WAITING' || world.tick < this.readyTick) return [];
    this.assertReady(aircraft);
    return [
      {
        id: this.requestId,
        aircraftId: aircraft.id,
        resourceIds: this.resources,
        requestedTick: this.readyTick,
        startsTick: world.tick,
        endsTick: world.tick + this.durationTicks,
        priority: 0,
        retainUntilReleased: true,
      },
    ];
  }

  accept(world: WorldState, decision: ResourceDecision, emit: Emit): void {
    const aircraft = world.aircraft[this.aircraftId]!;
    if (
      this.stage !== 'WAITING' ||
      decision.requestId !== this.requestId ||
      world.tick < this.readyTick
    )
      throw new Error('Unexpected pushback resource decision');
    this.assertReady(aircraft);
    this.assertStand(world, aircraft);
    if (!decision.granted) {
      if (aircraft.waitReason !== 'PUSHBACK_BLOCKED')
        emit({
          type: 'AIRCRAFT_HOLDING',
          aircraftId: aircraft.id,
          reasonCode: 'PUSHBACK_BLOCKED',
        });
      aircraft.waitReason = 'PUSHBACK_BLOCKED';
      return;
    }
    aircraft.activeReservationIds.push(
      ...decision.reservations.map((item) => item.id),
    );
    this.assertCorridor(world, aircraft);
    for (const reservation of decision.reservations)
      emit({
        type: 'RESERVATION_GRANTED',
        aircraftId: aircraft.id,
        resourceId: reservation.resourceId,
      });
    world.routes[this.routeId] = {
      id: this.routeId,
      aircraftId: aircraft.id,
      edgeIds: this.edges.map((edge) => edge.id),
      destinationNodeId: this.edges.at(-1)!.toNodeId,
      createdTick: world.tick,
      validatedForAircraftTypeId: aircraft.aircraftTypeId,
    };
    aircraft.activeRouteId = this.routeId;
    aircraft.activeRouteCursor = 0;
    world.clearances[this.clearanceId] = {
      id: this.clearanceId,
      aircraftId: aircraft.id,
      issuedBy: 'RAMP',
      action: 'PUSHBACK',
      resourceId: this.routeId,
      locationNodeId: this.edges.at(-1)!.toNodeId,
      issuedTick: world.tick,
      expiresTick: world.tick + this.durationTicks,
      status: 'ACTIVE',
    };
    aircraft.activeClearanceIds = [this.clearanceId];
    aircraft.waitReason = 'NONE';
    aircraft.pushbackStatus = 'ATTACHED';
    this.stage = 'ATTACHING';
    this.readyTick = world.tick + this.config.tugAttachTicks;
    emit({
      type: 'PUSHBACK_CLEARED',
      aircraftId: aircraft.id,
      resourceId: this.routeId,
    });
    emit({ type: 'TUG_ATTACHED', aircraftId: aircraft.id });
  }

  private assertParked(aircraft: AircraftInstance): void {
    if (
      aircraft.flightMode !== 'PARKED' ||
      aircraft.groundSpeedMps !== 0 ||
      aircraft.airSpeedMps !== 0 ||
      aircraft.verticalSpeedMps !== 0 ||
      aircraft.activeClearanceIds.length ||
      aircraft.activeRouteId ||
      aircraft.assignedStandId !== this.stand.id ||
      distance(aircraft.pose.position, this.stand.parkingPosition) > 1e-6 ||
      Math.abs(
        headingDifference(
          aircraft.pose.headingTrueRad,
          this.stand.headingTrueRad,
        ),
      ) > 1e-6
    )
      throw new Error(
        'Turnaround requires a stopped, aligned, parked aircraft',
      );
  }
  private assertReady(aircraft: AircraftInstance): void {
    this.assertParked(aircraft);
    if (
      aircraft.phase !== 'READY_FOR_PUSHBACK' ||
      !aircraft.turnaroundTasks?.length ||
      aircraft.turnaroundTasks.some((task) => task.status !== 'COMPLETED')
    )
      throw new Error('Pushback requires completed service tasks');
  }
  private assertStand(world: WorldState, aircraft: AircraftInstance): void {
    if (
      !this.standRequestId ||
      !aircraft.activeReservationIds.some((id) => {
        const item = world.reservations[id];
        return (
          item?.resourceId === this.stand.clearanceZoneId &&
          item.requestId === this.standRequestId &&
          item.aircraftId === aircraft.id &&
          item.status === 'ACTIVE' &&
          item.releasePolicy === 'EXPLICIT' &&
          item.startsTick <= world.tick
        );
      })
    )
      throw new Error(
        'Turnaround and pushback require retained stand protection',
      );
  }
  private assertCorridor(world: WorldState, aircraft: AircraftInstance): void {
    if (
      !this.resources.every((resourceId) =>
        aircraft.activeReservationIds.some((id) => {
          const item = world.reservations[id];
          return (
            item?.resourceId === resourceId &&
            item.requestId === this.requestId &&
            item.aircraftId === aircraft.id &&
            item.status === 'ACTIVE' &&
            item.releasePolicy === 'EXPLICIT' &&
            item.startsTick <= world.tick
          );
        }),
      )
    )
      throw new Error(
        'Pushback requires retained corridor and lane protection',
      );
  }

  move(world: WorldState, arbiter: ResourceArbiter, emit: Emit): void {
    if (
      this.stage !== 'ATTACHING' &&
      this.stage !== 'PUSHING' &&
      this.stage !== 'DISCONNECTING'
    )
      return;
    const aircraft = world.aircraft[this.aircraftId]!,
      clearance = world.clearances[this.clearanceId];
    this.assertStand(world, aircraft);
    this.assertCorridor(world, aircraft);
    if (
      clearance?.status !== 'ACTIVE' ||
      clearance.aircraftId !== aircraft.id ||
      clearance.action !== 'PUSHBACK' ||
      clearance.issuedBy !== 'RAMP' ||
      clearance.resourceId !== this.routeId ||
      clearance.locationNodeId !== this.edges.at(-1)!.toNodeId ||
      clearance.issuedTick > world.tick ||
      clearance.expiresTick <= world.tick ||
      !aircraft.activeClearanceIds.includes(this.clearanceId) ||
      aircraft.activeRouteId !== this.routeId ||
      aircraft.assignedStandId !== this.stand.id ||
      aircraft.phase !==
        (this.stage === 'ATTACHING' ? 'READY_FOR_PUSHBACK' : 'PUSHBACK') ||
      aircraft.flightMode !==
        (this.stage === 'ATTACHING' ? 'PARKED' : 'PUSHBACK')
    )
      throw new Error('Pushback movement lacks scoped ramp authority');
    if (this.stage === 'ATTACHING') {
      if (world.tick < this.readyTick) return;
      this.stage = 'PUSHING';
      this.startedTick = world.tick;
      aircraft.phase = 'PUSHBACK';
      aircraft.phaseSinceTick = world.tick;
      aircraft.flightMode = 'PUSHBACK';
      emit({ type: 'PUSHBACK_STARTED', aircraftId: aircraft.id });
    }
    if (this.stage === 'PUSHING') {
      const seconds = (world.tick - this.startedTick) * 0.1;
      const motion = sampleTaxiMotion(this.profile, seconds),
        pose = this.path.sample(motion.distanceM);
      aircraft.pose.position = pose.position;
      aircraft.pose.headingTrueRad =
        (pose.headingTrueRad + Math.PI) % (2 * Math.PI);
      aircraft.groundSpeedMps = motion.speedMps;
      aircraft.activeRouteCursor = pose.edgeIndex;
      if (seconds < this.profile.durationSeconds) return;
      this.stage = 'DISCONNECTING';
      this.readyTick = world.tick + this.config.tugDisconnectTicks;
      aircraft.pushbackStatus = 'DISCONNECTING';
      emit({ type: 'PUSHBACK_STOPPED', aircraftId: aircraft.id });
    }
    if (world.tick < this.readyTick) return;
    // The full reverse template has ended outside the stand, with the aircraft stopped.
    // Keep the occupied corridor/lanes protected until the later taxi-out controller takes over.
    for (const item of arbiter.releaseResources(this.standRequestId, [
      this.stand.clearanceZoneId,
    ]))
      emit({
        type: 'RESERVATION_RELEASED',
        aircraftId: aircraft.id,
        resourceId: item.resourceId,
      });
    aircraft.activeReservationIds = aircraft.activeReservationIds.filter(
      (id) => world.reservations[id]?.resourceId !== this.stand.clearanceZoneId,
    );
    clearance.status = 'COMPLETED';
    aircraft.activeClearanceIds = [];
    delete aircraft.activeRouteId;
    delete aircraft.activeRouteCursor;
    delete aircraft.assignedStandId;
    aircraft.phase = 'RAMP_OUT';
    aircraft.phaseSinceTick = world.tick;
    aircraft.flightMode = 'SURFACE';
    aircraft.waitReason = 'CLEARANCE_REQUIRED';
    aircraft.pushbackStatus = 'COMPLETE';
    this.stage = 'DONE';
    emit({ type: 'TUG_DISCONNECTED', aircraftId: aircraft.id });
    emit({
      type: 'STAND_VACATED',
      aircraftId: aircraft.id,
      resourceId: this.stand.id,
    });
    emit({ type: 'PUSHBACK_COMPLETED', aircraftId: aircraft.id });
  }
}
