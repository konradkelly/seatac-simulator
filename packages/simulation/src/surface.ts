import type {
  AircraftInstance,
  AircraftType,
  ConflictZone,
  DomainEvent,
  FlightPhase,
  TaxiEdge,
  TaxiNode,
  WaitReason,
  WorldState,
} from '../../../src/contracts.js';
import type { ResourceDecision, ResourceRequest } from './resources.js';
import { ResourceArbiter, compareIds } from './resources.js';
import { assertTickCount } from './clock.js';
import { TaxiGraph, distance } from './taxi-graph.js';
import { createTaxiMotionProfile, sampleTaxiMotion } from './taxi-motion.js';
import type { TaxiMotionProfile } from './taxi-motion.js';

type Emit = (event: Omit<DomainEvent, 'id' | 'tick' | 'sequence'>) => void;
export interface TaxiJourney {
  aircraftId: string;
  callsign: string;
  aircraftTypeId: string;
  fromNodeId: string;
  toNodeId: string;
}
export interface SurfaceScenario {
  /** This implementation only accepts explicitly synthetic geometry. */
  geometryStatus: 'SYNTHETIC';
  nodes: readonly TaxiNode[];
  edges: readonly TaxiEdge[];
  aircraftTypes: readonly AircraftType[];
  journeys: readonly TaxiJourney[];
}
interface JourneyState {
  edges?: TaxiEdge[];
  profile?: TaxiMotionProfile;
  resourceIds: string[];
  startedTick?: number;
  finished: boolean;
}

/** Only the implemented surface transitions are accepted; other lifecycle phases remain pending. */
export function transitionSurfacePhase(
  aircraft: AircraftInstance,
  next: FlightPhase,
  tick: number,
  guards: { clearance: boolean; reservations: boolean },
): void {
  assertTickCount(tick);
  if (tick < aircraft.phaseSinceTick || aircraft.flightMode !== 'SURFACE')
    throw new Error('Invalid surface transition context');
  if (
    (aircraft.phase === 'HOLD_SHORT' &&
      next === 'TAXI_OUT' &&
      aircraft.groundSpeedMps === 0 &&
      guards.clearance &&
      guards.reservations) ||
    (aircraft.phase === 'TAXI_OUT' &&
      next === 'HOLD_SHORT' &&
      aircraft.groundSpeedMps === 0)
  ) {
    aircraft.phase = next;
    aircraft.phaseSinceTick = tick;
    return;
  }
  throw new Error(`Unguarded surface transition: ${aircraft.phase} -> ${next}`);
}

/** Conservative whole-route reservation. No turns, ramp moves, runway entry, or mid-route revocation yet. */
export class SurfaceController {
  private readonly journeys = new Map<string, JourneyState>();
  private clearances: {
    tick: number;
    aircraftId: string;
    validForTicks: number;
  }[] = [];

  constructor(
    scenario: SurfaceScenario,
    zones: readonly ConflictZone[],
    world: WorldState,
  ) {
    if (scenario.geometryStatus !== 'SYNTHETIC')
      throw new Error('Only synthetic surface geometry is supported');
    const graph = new TaxiGraph(scenario.nodes, scenario.edges, zones);
    const types = new Map<string, AircraftType>();
    for (const type of scenario.aircraftTypes) {
      if (
        !type.typeId ||
        types.has(type.typeId) ||
        ![
          type.lengthM,
          type.wingspanM,
          type.minGroundTurnRadiusM,
          type.taxiSpeedLimitMps,
          type.maxTaxiAccelerationMps2,
          type.maxGroundBrakingMps2,
        ].every((value) => Number.isFinite(value) && value > 0)
      )
        throw new Error('Invalid aircraft type');
      types.set(type.typeId, type);
    }
    const zoneKinds = new Map(zones.map((zone) => [zone.id, zone.kind]));
    for (const journey of [...scenario.journeys].sort((a, b) =>
      compareIds(a.aircraftId, b.aircraftId),
    )) {
      const type = types.get(journey.aircraftTypeId);
      if (
        !journey.aircraftId ||
        !journey.callsign ||
        !type ||
        this.journeys.has(journey.aircraftId)
      )
        throw new Error('Invalid taxi journey');
      if (journey.fromNodeId === journey.toNodeId)
        throw new Error('Taxi journey must have distinct endpoints');
      const edges = graph.findRoute(journey.fromNodeId, journey.toNodeId, type);
      const origin = graph.nodes.get(journey.fromNodeId)!.position;
      const destination = graph.nodes.get(journey.toNodeId)!;
      if (destination.kind !== 'HOLD_POSITION')
        throw new Error(
          'Taxi departure routes must terminate at a hold position',
        );
      const state: JourneyState = {
        resourceIds: [],
        finished: false,
      };
      let heading = 0;
      if (edges) {
        const length = edges.reduce((sum, edge) => sum + edge.lengthM, 0);
        if (
          Math.abs(distance(origin, destination.position) - length) > 1e-6 ||
          Math.abs(origin.upM - destination.position.upM) > 1e-6
        )
          throw new Error('Only straight, level taxi routes are supported');
        const protectedEdges = edges.filter(
          (edge) => edge.conflictZoneIds.length,
        );
        if (!protectedEdges.length)
          throw new Error('Taxi routes must name a conflict resource');
        let cursor = 0;
        for (const edge of edges) {
          if (
            edge.controlDomain !== 'GROUND' ||
            graph.nodes.get(edge.fromNodeId)!.kind === 'RUNWAY_ENTRY' ||
            graph.nodes.get(edge.toNodeId)!.kind === 'RUNWAY_ENTRY' ||
            edge.conflictZoneIds.some(
              (id) =>
                zoneKinds.get(id) !== 'TAXILANE' &&
                zoneKinds.get(id) !== 'TAXI_INTERSECTION',
            )
          )
            throw new Error(
              'Runway and ramp movement is not supported by the taxi controller',
            );
          if (
            edge.conflictZoneIds.length &&
            (cursor < type.lengthM / 2 ||
              length - cursor - edge.lengthM < type.lengthM / 2)
          )
            throw new Error(
              'Route endpoints must leave the entire aircraft outside protected segments',
            );
          cursor += edge.lengthM;
        }
        state.edges = edges;
        state.resourceIds = [
          ...new Set(edges.flatMap((edge) => [...edge.conflictZoneIds])),
        ].sort(compareIds);
        state.profile = createTaxiMotionProfile(
          length,
          Math.min(
            type.taxiSpeedLimitMps,
            ...edges.map((edge) => edge.maxGroundSpeedMps),
          ),
          type.maxTaxiAccelerationMps2,
          type.maxGroundBrakingMps2,
        );
        heading = Math.atan2(
          destination.position.eastM - origin.eastM,
          destination.position.northM - origin.northM,
        );
        const routeId = `surface:route:${journey.aircraftId}`;
        world.routes[routeId] = {
          id: routeId,
          aircraftId: journey.aircraftId,
          edgeIds: edges.map((edge) => edge.id),
          destinationNodeId: journey.toNodeId,
          createdTick: 0,
          validatedForAircraftTypeId: type.typeId,
        };
      }
      this.journeys.set(journey.aircraftId, state);
      Object.defineProperty(world.aircraft, journey.aircraftId, {
        enumerable: true,
        configurable: true,
        writable: true,
        value: {
          id: journey.aircraftId,
          callsign: journey.callsign,
          aircraftTypeId: type.typeId,
          pose: {
            position: structuredClone(origin),
            headingTrueRad: heading,
            pitchRad: 0,
            rollRad: 0,
          },
          groundSpeedMps: 0,
          airSpeedMps: 0,
          verticalSpeedMps: 0,
          phase: 'HOLD_SHORT',
          phaseSinceTick: 0,
          flightMode: 'SURFACE',
          waitReason: 'NONE',
          activeClearanceIds: [],
          activeReservationIds: [],
          ...(edges
            ? {
                activeRouteId: `surface:route:${journey.aircraftId}`,
                activeRouteCursor: 0,
              }
            : {}),
        } satisfies AircraftInstance,
      });
    }
  }

  scheduleClearance(
    tick: number,
    aircraftId: string,
    validForTicks: number,
  ): void {
    assertTickCount(validForTicks);
    assertTickCount(tick + validForTicks);
    if (!validForTicks || !this.journeys.has(aircraftId))
      throw new Error('Invalid taxi clearance request');
    if (
      this.clearances.some(
        (item) => item.tick === tick && item.aircraftId === aircraftId,
      )
    )
      throw new Error('Duplicate taxi clearance command');
    this.clearances.push({ tick, aircraftId, validForTicks });
  }

  ownsRequest(id: string): boolean {
    return id.startsWith('surface:move:');
  }

  prepare(world: WorldState, emit: Emit): ResourceRequest[] {
    // Expire before commands so replacement can be issued at the expiry tick.
    for (const [id] of this.journeys) {
      const aircraft = world.aircraft[id]!;
      const clearance = world.clearances[aircraft.activeClearanceIds[0] ?? ''];
      if (
        clearance &&
        clearance.status === 'ACTIVE' &&
        world.tick >= clearance.expiresTick
      ) {
        clearance.status = 'EXPIRED';
        aircraft.activeClearanceIds = [];
        emit({ type: 'TAXI_CLEARANCE_EXPIRED', aircraftId: id });
      }
    }
    const dueClearances = this.clearances
      .filter((item) => item.tick === world.tick)
      .sort((a, b) => compareIds(a.aircraftId, b.aircraftId));
    this.clearances = this.clearances.filter((item) => item.tick > world.tick);
    for (const command of dueClearances) {
      const state = this.journeys.get(command.aircraftId)!;
      const aircraft = world.aircraft[command.aircraftId]!;
      if (
        !state.edges ||
        state.finished ||
        state.startedTick !== undefined ||
        aircraft.activeClearanceIds.length
      ) {
        emit({
          type: 'TAXI_CLEARANCE_REJECTED',
          aircraftId: aircraft.id,
          reasonCode: 'INVALID_TAXI_STATE',
        });
        continue;
      }
      const id = `surface:clearance:${aircraft.id}:${world.tick}`;
      world.clearances[id] = {
        id,
        aircraftId: aircraft.id,
        issuedBy: 'GROUND',
        action: 'TAXI',
        resourceId: aircraft.activeRouteId!,
        issuedTick: world.tick,
        expiresTick: world.tick + command.validForTicks,
        status: 'ACTIVE',
      };
      aircraft.activeClearanceIds = [id];
      emit({
        type: 'TAXI_CLEARANCE_ISSUED',
        aircraftId: aircraft.id,
        resourceId: aircraft.activeRouteId!,
      });
    }
    const requests: ResourceRequest[] = [];
    for (const [id, state] of this.journeys) {
      const aircraft = world.aircraft[id]!;
      const clearance = world.clearances[aircraft.activeClearanceIds[0] ?? ''];
      if (state.finished || state.startedTick !== undefined) continue;
      if (!state.profile) {
        this.wait(aircraft, 'ROUTE_UNAVAILABLE', emit);
        continue;
      }
      const durationTicks = Math.ceil(state.profile.durationSeconds / 0.1);
      if (
        !clearance ||
        clearance.status !== 'ACTIVE' ||
        clearance.expiresTick < world.tick + durationTicks
      ) {
        this.wait(aircraft, 'CLEARANCE_REQUIRED', emit);
        continue;
      }
      requests.push({
        id: `surface:move:${id}`,
        aircraftId: id,
        resourceIds: state.resourceIds,
        requestedTick: clearance.issuedTick,
        startsTick: world.tick,
        endsTick: world.tick + durationTicks,
        priority: 0,
        retainUntilReleased: true,
      });
    }
    return requests;
  }

  acceptDecision(
    world: WorldState,
    decision: ResourceDecision,
    emit: Emit,
  ): void {
    const id = decision.requestId.slice('surface:move:'.length);
    const state = this.journeys.get(id)!;
    const aircraft = world.aircraft[id]!;
    if (!decision.granted) {
      this.wait(aircraft, 'TAXI_SEGMENT_BUSY', emit);
      return;
    }
    aircraft.activeReservationIds = decision.reservations.map(
      (reservation) => reservation.id,
    );
    const clearance = world.clearances[aircraft.activeClearanceIds[0] ?? ''];
    transitionSurfacePhase(aircraft, 'TAXI_OUT', world.tick, {
      clearance:
        clearance?.status === 'ACTIVE' &&
        clearance.action === 'TAXI' &&
        clearance.aircraftId === id &&
        clearance.resourceId === aircraft.activeRouteId &&
        clearance.expiresTick >=
          world.tick + Math.ceil(state.profile!.durationSeconds / 0.1),
      reservations: state.resourceIds.every((resourceId) =>
        decision.reservations.some(
          (reservation) =>
            reservation.resourceId === resourceId &&
            reservation.aircraftId === id &&
            reservation.status === 'ACTIVE' &&
            reservation.releasePolicy === 'EXPLICIT',
        ),
      ),
    });
    aircraft.waitReason = 'NONE';
    state.startedTick = world.tick;
    for (const reservation of decision.reservations)
      emit({
        type: 'RESERVATION_GRANTED',
        aircraftId: id,
        resourceId: reservation.resourceId,
        details: {
          requestId: decision.requestId,
          reservationId: reservation.id,
          startsTick: reservation.startsTick,
          endsTick: reservation.endsTick,
        },
      });
    emit({
      type: 'TAXI_STARTED',
      aircraftId: id,
      resourceId: aircraft.activeRouteId!,
    });
  }

  move(world: WorldState, arbiter: ResourceArbiter, emit: Emit): void {
    for (const [id, state] of this.journeys) {
      if (state.startedTick === undefined || state.finished) continue;
      const aircraft = world.aircraft[id]!;
      const profile = state.profile!;
      const clearance = world.clearances[aircraft.activeClearanceIds[0]!]!;
      if (clearance.status !== 'ACTIVE' || clearance.expiresTick <= world.tick)
        throw new Error('Moving aircraft lacks taxi clearance');
      if (
        !state.resourceIds.every((resourceId) =>
          aircraft.activeReservationIds.some((reservationId) => {
            const reservation = world.reservations[reservationId];
            return (
              reservation?.status === 'ACTIVE' &&
              reservation.aircraftId === id &&
              reservation.resourceId === resourceId &&
              reservation.releasePolicy === 'EXPLICIT'
            );
          }),
        )
      )
        throw new Error('Moving aircraft lacks protected route reservations');
      const motion = sampleTaxiMotion(
        profile,
        (world.tick - state.startedTick + 1) * 0.1,
      );
      const first = state.edges![0]!.centerline[0]!;
      const last = state.edges!.at(-1)!.centerline.at(-1)!;
      const fraction = motion.distanceM / profile.lengthM;
      aircraft.pose.position = {
        eastM: first.eastM + (last.eastM - first.eastM) * fraction,
        northM: first.northM + (last.northM - first.northM) * fraction,
        upM: first.upM,
      };
      aircraft.groundSpeedMps = motion.speedMps;
      let edgeIndex = 0;
      let edgeEnd = state.edges![0]!.lengthM;
      while (motion.distanceM >= edgeEnd && edgeIndex < state.edges!.length - 1)
        edgeEnd += state.edges![++edgeIndex]!.lengthM;
      aircraft.activeRouteCursor = edgeIndex;
      if (motion.distanceM < profile.lengthM) continue;
      transitionSurfacePhase(aircraft, 'HOLD_SHORT', world.tick, {
        clearance: true,
        reservations: true,
      });
      aircraft.waitReason = 'RUNWAY_SLOT';
      clearance.status = 'COMPLETED';
      aircraft.activeClearanceIds = [];
      for (const reservation of arbiter.releaseRequest(`surface:move:${id}`))
        emit({
          type: 'RESERVATION_RELEASED',
          aircraftId: id,
          resourceId: reservation.resourceId,
          details: {
            requestId: reservation.requestId,
            reservationId: reservation.id,
          },
        });
      aircraft.activeReservationIds = [];
      state.finished = true;
      emit({
        type: 'TAXI_ROUTE_COMPLETED',
        aircraftId: id,
        resourceId: aircraft.activeRouteId!,
      });
    }
  }

  private wait(
    aircraft: AircraftInstance,
    reason: WaitReason,
    emit: Emit,
  ): void {
    if (aircraft.waitReason === reason) return;
    aircraft.waitReason = reason;
    emit({
      type: 'AIRCRAFT_HOLDING',
      aircraftId: aircraft.id,
      reasonCode: reason,
    });
  }
}
