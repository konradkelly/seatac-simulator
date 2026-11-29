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
import { TaxiGraph } from './taxi-graph.js';
import { TaxiPath } from './taxi-path.js';
import { createTaxiMotionProfile, sampleTaxiMotion } from './taxi-motion.js';
import type { TaxiMotionProfile } from './taxi-motion.js';
import type { RunwayCoordinator } from './runway.js';

type Emit = (event: Omit<DomainEvent, 'id' | 'tick' | 'sequence'>) => void;
export interface TaxiJourney {
  aircraftId: string;
  callsign: string;
  aircraftTypeId: string;
  fromNodeId: string;
  toNodeId: string;
  crossingId?: string;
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
  path?: TaxiPath;
  resourceIds: string[];
  startedTick?: number;
  finished: boolean;
  crossing?: {
    id: string;
    physicalRunwayId: string;
    entryNodeId: string;
    entryDistanceM: number;
    exitDistanceM: number;
    halfLengthM: number;
    entered: boolean;
    vacated: boolean;
  };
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

/** Conservative whole-route protection; runway crossing requires a separate scoped authority. */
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
    private readonly runway?: RunwayCoordinator,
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
      if (
        type.maxTaxiLateralAccelerationMps2 !== undefined &&
        (!Number.isFinite(type.maxTaxiLateralAccelerationMps2) ||
          type.maxTaxiLateralAccelerationMps2 <= 0)
      )
        throw new Error('Invalid lateral acceleration limit');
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
      if (journey.crossingId && !runway)
        throw new Error('Runway crossing needs a runway coordinator');
      const crossing = journey.crossingId
        ? runway!.getCrossing(journey.crossingId)
        : undefined;
      let heading = 0;
      if (edges) {
        if (crossing) {
          const first = edges.findIndex(
            (edge) => edge.id === crossing.edgeIds[0],
          );
          if (
            journey.fromNodeId !== crossing.holdNodeId ||
            first < 0 ||
            crossing.edgeIds.some(
              (id, index) => edges[first + index]?.id !== id,
            )
          )
            throw new Error(
              'Crossing route must start at its nominated hold and follow its scoped crossing edges',
            );
          const entryDistanceM = edges
            .slice(0, first)
            .reduce((sum, edge) => sum + edge.lengthM, 0);
          state.crossing = {
            id: crossing.id,
            physicalRunwayId: crossing.physicalRunwayId,
            entryNodeId: crossing.entryNodeId,
            entryDistanceM,
            exitDistanceM:
              entryDistanceM +
              edges
                .slice(first, first + crossing.edgeIds.length)
                .reduce((sum, edge) => sum + edge.lengthM, 0),
            halfLengthM: type.lengthM / 2,
            entered: false,
            vacated: false,
          };
        }
        const path = new TaxiPath(edges);
        if (crossing && Number.isFinite(path.minimumRadiusM))
          throw new Error(
            'Crossing journeys currently require a straight perpendicular path',
          );
        const length = path.lengthM;
        if (path.minimumRadiusM < type.minGroundTurnRadiusM)
          throw new Error('Taxi path exceeds aircraft turning capability');
        if (
          Number.isFinite(path.minimumRadiusM) &&
          type.maxTaxiLateralAccelerationMps2 === undefined
        )
          throw new Error(
            'Curved routes need an explicit modeled lateral acceleration limit',
          );
        state.path = path;
        const protectedEdges = edges.filter(
          (edge) => edge.conflictZoneIds.length,
        );
        if (!protectedEdges.length)
          throw new Error('Taxi routes must name a conflict resource');
        let cursor = 0;
        for (const edge of edges) {
          if (
            edge.controlDomain !== 'GROUND' ||
            [edge.fromNodeId, edge.toNodeId].some(
              (id) =>
                graph.nodes.get(id)!.kind === 'RUNWAY_ENTRY' &&
                (!crossing ||
                  (id !== crossing.entryNodeId && id !== crossing.exitNodeId)),
            ) ||
            edge.conflictZoneIds.some(
              (id) =>
                zoneKinds.get(id) !== 'TAXILANE' &&
                zoneKinds.get(id) !== 'TAXI_INTERSECTION' &&
                !(
                  crossing?.edgeIds.includes(edge.id) &&
                  (id === crossing.runwayResourceId ||
                    id === crossing.conflictZoneId)
                ),
            )
          )
            throw new Error(
              'Runway movement requires a declared crossing; ramp movement is unsupported',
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
            Number.isFinite(path.minimumRadiusM)
              ? Math.sqrt(
                  type.maxTaxiLateralAccelerationMps2! * path.minimumRadiusM,
                )
              : Infinity,
            ...edges.map((edge) => edge.maxGroundSpeedMps),
          ),
          type.maxTaxiAccelerationMps2,
          type.maxGroundBrakingMps2,
        );
        heading = path.sample(0).headingTrueRad;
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

  getJourneyDurationTicks(aircraftId: string): number | undefined {
    const profile = this.journeys.get(aircraftId)?.profile;
    return profile ? Math.ceil(profile.durationSeconds / 0.1) : undefined;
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
      const crossingRequest = state.crossing
        ? this.runway!.eligible(
            id,
            state.crossing.id,
            world.tick,
            durationTicks,
          )
        : undefined;
      if (state.crossing && !crossingRequest) {
        this.wait(aircraft, 'RUNWAY_CROSSING', emit);
        continue;
      }
      requests.push({
        id: `surface:move:${id}`,
        aircraftId: id,
        resourceIds: state.resourceIds,
        requestedTick: Math.max(
          clearance.issuedTick,
          crossingRequest?.requestedTick ?? 0,
        ),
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
      this.wait(
        aircraft,
        state.crossing ? 'RUNWAY_CROSSING' : 'TAXI_SEGMENT_BUSY',
        emit,
      );
      return;
    }
    aircraft.activeReservationIds = decision.reservations.map(
      (reservation) => reservation.id,
    );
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
    const clearance = world.clearances[aircraft.activeClearanceIds[0] ?? ''];
    if (state.crossing)
      this.runway!.authorize(
        world,
        aircraft,
        state.crossing.id,
        Math.ceil(state.profile!.durationSeconds / 0.1),
        decision.reservations,
        emit,
      );
    transitionSurfacePhase(aircraft, 'TAXI_OUT', world.tick, {
      clearance:
        clearance?.status === 'ACTIVE' &&
        clearance.action === 'TAXI' &&
        clearance.aircraftId === id &&
        clearance.resourceId === aircraft.activeRouteId &&
        clearance.expiresTick >=
          world.tick + Math.ceil(state.profile!.durationSeconds / 0.1) &&
        (!state.crossing ||
          this.runway!.hasClearance(world, aircraft, state.crossing.id)),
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
        state.crossing &&
        !this.runway!.hasClearance(world, aircraft, state.crossing.id)
      )
        throw new Error(
          'Moving aircraft lacks scoped runway crossing permission',
        );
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
      const pathPose = state.path!.sample(motion.distanceM);
      aircraft.pose.position = pathPose.position;
      aircraft.pose.headingTrueRad = pathPose.headingTrueRad;
      aircraft.groundSpeedMps = motion.speedMps;
      aircraft.activeRouteCursor = pathPose.edgeIndex;
      if (state.crossing) {
        const crossing = state.crossing;
        if (
          !crossing.entered &&
          motion.distanceM >= crossing.entryDistanceM - crossing.halfLengthM
        ) {
          crossing.entered = true;
          emit({
            type: 'RUNWAY_ENTRY',
            aircraftId: id,
            resourceId: crossing.physicalRunwayId,
            details: {
              action: 'RUNWAY_CROSS',
              entryNodeId: crossing.entryNodeId,
            },
          });
        }
        if (
          !crossing.vacated &&
          motion.distanceM > crossing.exitDistanceM + crossing.halfLengthM
        ) {
          crossing.vacated = true;
          emit({
            type: 'RUNWAY_VACATED',
            aircraftId: id,
            resourceId: crossing.physicalRunwayId,
            reasonCode: 'FULL_LENGTH_CLEAR',
          });
        }
      }
      if (motion.distanceM < profile.lengthM) continue;
      transitionSurfacePhase(aircraft, 'HOLD_SHORT', world.tick, {
        clearance: true,
        reservations: true,
      });
      aircraft.waitReason = 'RUNWAY_SLOT';
      for (const clearanceId of aircraft.activeClearanceIds)
        world.clearances[clearanceId]!.status = 'COMPLETED';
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
