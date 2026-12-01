import type {
  AircraftInstance,
  Clearance,
  ConflictZone,
  DomainEvent,
  EnuPointM,
  Reservation,
  RunwayDirection,
  RunwayPhysical,
  TaxiEdge,
  TaxiNode,
  WorldState,
} from '../../../src/contracts.js';
import { assertTickCount } from './clock.js';
import { compareIds } from './resources.js';
import { distance, headingDifference } from './taxi-path.js';

type Emit = (event: Omit<DomainEvent, 'id' | 'tick' | 'sequence'>) => void;
export interface RunwayCrossingDefinition {
  id: string;
  physicalRunwayId: string;
  holdNodeId: string;
  entryNodeId: string;
  exitNodeId: string;
  edgeIds: readonly string[];
  conflictZoneId: string;
}
export interface RunwayConfiguration {
  physicalRunways: readonly RunwayPhysical[];
  directions: readonly RunwayDirection[];
  crossings: readonly RunwayCrossingDefinition[];
}
export interface CrossingRequest {
  id: string;
  aircraftId: string;
  physicalRunwayId: string;
  entryNodeId: string;
  validForTicks: number;
}
interface PendingCrossing extends CrossingRequest {
  requestedTick: number;
  announced: boolean;
}
export interface CrossingRequestSnapshot {
  id: string;
  aircraftId: string;
  physicalRunwayId: string;
  entryNodeId: string;
  requestedTick: number;
  expiresTick: number;
  status: 'SCHEDULED' | 'PENDING';
}

/** One physical runway resource for both directions. Crossing permission is issued only with a grant. */
export class RunwayCoordinator {
  private readonly strips = new Map<string, RunwayPhysical>();
  private readonly directions = new Map<string, RunwayDirection>();
  private readonly crossings = new Map<string, RunwayCrossingDefinition>();
  private readonly pending = new Map<string, PendingCrossing>();
  private readonly usedIds = new Set<string>();
  private readonly holds = new Map<string, EnuPointM>();

  constructor(
    config: RunwayConfiguration,
    zones: readonly ConflictZone[],
    nodes: readonly TaxiNode[],
    edges: readonly TaxiEdge[],
  ) {
    const zoneMap = new Map(zones.map((zone) => [zone.id, zone]));
    for (const strip of config.physicalRunways) {
      if (
        !strip.id ||
        this.strips.has(strip.id) ||
        zoneMap.get(strip.protectedZoneId)?.kind !== 'RUNWAY_PROTECTED' ||
        !Number.isFinite(strip.widthM) ||
        strip.widthM <= 0 ||
        ![strip.endpointA, strip.endpointB].every((point) =>
          [point.eastM, point.northM, point.upM].every(Number.isFinite),
        ) ||
        Math.hypot(
          strip.endpointA.eastM - strip.endpointB.eastM,
          strip.endpointA.northM - strip.endpointB.northM,
        ) <= 0 ||
        Math.abs(strip.endpointA.upM - strip.endpointB.upM) > 1e-6 ||
        strip.directionIds.length !== 2 ||
        strip.directionIds[0] === strip.directionIds[1] ||
        [...this.strips.values()].some(
          (other) => other.protectedZoneId === strip.protectedZoneId,
        )
      )
        throw new Error('Invalid physical runway definition');
      this.strips.set(strip.id, structuredClone(strip));
    }
    for (const direction of config.directions) {
      const strip = this.strips.get(direction.physicalRunwayId);
      if (
        !direction.id ||
        this.directions.has(direction.id) ||
        !strip?.directionIds.includes(direction.id) ||
        !Number.isFinite(direction.headingTrueRad)
      )
        throw new Error('Invalid runway direction mapping');
      this.directions.set(direction.id, structuredClone(direction));
      const atA = distance(direction.threshold, strip.endpointA) < 1e-6;
      const atB = distance(direction.threshold, strip.endpointB) < 1e-6;
      const expected = Math.atan2(
        (atA ? strip.endpointB : strip.endpointA).eastM -
          direction.threshold.eastM,
        (atA ? strip.endpointB : strip.endpointA).northM -
          direction.threshold.northM,
      );
      if (
        (!atA && !atB) ||
        ![
          direction.threshold.eastM,
          direction.threshold.northM,
          direction.threshold.upM,
        ].every(Number.isFinite) ||
        Math.abs(headingDifference(expected, direction.headingTrueRad)) > 1e-6
      )
        throw new Error(
          'Runway direction threshold/heading must match the physical strip',
        );
    }
    for (const strip of this.strips.values())
      if (strip.directionIds.some((id) => !this.directions.has(id)))
        throw new Error('Missing reciprocal runway direction');
    const nodeMap = new Map(nodes.map((node) => [node.id, node]));
    const edgeMap = new Map(edges.map((edge) => [edge.id, edge]));
    for (const crossing of config.crossings) {
      const strip = this.strips.get(crossing.physicalRunwayId);
      const hold = nodeMap.get(crossing.holdNodeId),
        entry = nodeMap.get(crossing.entryNodeId),
        exit = nodeMap.get(crossing.exitNodeId);
      if (
        !crossing.id ||
        this.crossings.has(crossing.id) ||
        !strip ||
        hold?.kind !== 'HOLD_POSITION' ||
        entry?.kind !== 'RUNWAY_ENTRY' ||
        !exit ||
        hold.relatedRunwayId !== strip.id ||
        entry.relatedRunwayId !== strip.id ||
        exit.relatedRunwayId !== strip.id ||
        crossing.holdNodeId === crossing.entryNodeId ||
        crossing.entryNodeId === crossing.exitNodeId ||
        zoneMap.get(crossing.conflictZoneId)?.kind !== 'RUNWAY_CROSSING' ||
        !crossing.edgeIds.length ||
        new Set(crossing.edgeIds).size !== crossing.edgeIds.length
      )
        throw new Error('Invalid runway crossing scope');
      const crossingZone = zoneMap.get(crossing.conflictZoneId)!;
      if (
        !crossingZone.incompatibleWith.includes(strip.protectedZoneId) &&
        !zoneMap
          .get(strip.protectedZoneId)!
          .incompatibleWith.includes(crossing.conflictZoneId)
      )
        throw new Error(
          'Crossing must conflict with physical runway protection',
        );
      let cursor = crossing.entryNodeId;
      for (const id of crossing.edgeIds) {
        const edge = edgeMap.get(id);
        if (
          !edge ||
          edge.curve ||
          edge.fromNodeId !== cursor ||
          !edge.enabled ||
          !edge.conflictZoneIds.includes(strip.protectedZoneId) ||
          !edge.conflictZoneIds.includes(crossing.conflictZoneId)
        )
          throw new Error(
            'Crossing edges must connect and claim both runway and crossing protection',
          );
        cursor = edge.toNodeId;
      }
      if (cursor !== crossing.exitNodeId)
        throw new Error('Crossing exit does not match its edges');
      const a = strip.endpointA,
        b = strip.endpointB;
      const length = distance(a, b),
        east = (b.eastM - a.eastM) / length,
        north = (b.northM - a.northM) / length;
      const along = (point: EnuPointM) =>
        (point.eastM - a.eastM) * east + (point.northM - a.northM) * north;
      const lateral = (point: EnuPointM) =>
        (point.eastM - a.eastM) * north - (point.northM - a.northM) * east;
      const entrySide = lateral(entry.position),
        exitSide = lateral(exit.position),
        holdSide = lateral(hold.position);
      if (
        Math.abs(Math.abs(entrySide) - strip.widthM / 2) > 1e-6 ||
        Math.abs(Math.abs(exitSide) - strip.widthM / 2) > 1e-6 ||
        entrySide * exitSide >= 0 ||
        Math.abs(along(entry.position) - along(exit.position)) > 1e-6 ||
        Math.abs(along(hold.position) - along(entry.position)) > 1e-6 ||
        along(entry.position) <= 0 ||
        along(entry.position) >= length ||
        holdSide * entrySide <= 0 ||
        Math.abs(holdSide) <= Math.abs(entrySide) ||
        [hold, entry, exit].some(
          (node) => Math.abs(node.position.upM - a.upM) > 1e-6,
        )
      )
        throw new Error(
          'Crossing must traverse the level strip perpendicularly from an outside hold',
        );
      if (
        [...this.crossings.values()].some(
          (other) =>
            other.physicalRunwayId === strip.id &&
            other.entryNodeId === crossing.entryNodeId,
        )
      )
        throw new Error('Ambiguous crossing entry');
      this.crossings.set(crossing.id, structuredClone(crossing));
      this.holds.set(crossing.id, structuredClone(hold.position));
    }
  }

  getDirection(id: string): RunwayDirection {
    const direction = this.directions.get(id);
    if (!direction) throw new Error('Unknown runway direction');
    return structuredClone(direction);
  }
  getPhysicalRunway(id: string): RunwayPhysical {
    const strip = this.strips.get(id);
    if (!strip) throw new Error('Unknown physical runway');
    return structuredClone(strip);
  }
  getPhysicalRunways(): RunwayPhysical[] {
    return structuredClone([...this.strips.values()]);
  }
  authorizeLanding(
    world: WorldState,
    aircraft: AircraftInstance,
    directionId: string,
    durationTicks: number,
    reservations: readonly Reservation[],
    emit: Emit,
  ): void {
    const direction = this.getDirection(directionId),
      strip = this.getPhysicalRunway(direction.physicalRunwayId);
    if (
      aircraft.flightMode !== 'AIR' ||
      aircraft.phase !== 'APPROACH' ||
      !reservations.some(
        (item) =>
          item.aircraftId === aircraft.id &&
          item.resourceId === strip.protectedZoneId &&
          item.status === 'ACTIVE' &&
          item.releasePolicy === 'EXPLICIT',
      )
    )
      throw new Error(
        'Landing requires approach state and retained runway protection',
      );
    const id = `runway:land:${aircraft.id}`;
    world.clearances[id] = {
      id,
      aircraftId: aircraft.id,
      issuedBy: 'RUNWAY',
      action: 'LAND',
      runwayDirectionId: directionId,
      resourceId: strip.id,
      issuedTick: world.tick,
      expiresTick: world.tick + durationTicks,
      status: 'ACTIVE',
    };
    aircraft.activeClearanceIds.push(id);
    emit({
      type: 'LANDING_CLEARED',
      aircraftId: aircraft.id,
      resourceId: strip.id,
    });
  }
  hasLandingClearance(
    world: WorldState,
    aircraft: AircraftInstance,
    directionId: string,
  ): boolean {
    const strip = this.getDirection(directionId).physicalRunwayId;
    return (
      aircraft.assignedRunwayDirectionId === directionId &&
      aircraft.activeClearanceIds.some((id) => {
        const item = world.clearances[id];
        return (
          item?.aircraftId === aircraft.id &&
          item.action === 'LAND' &&
          item.runwayDirectionId === directionId &&
          item.issuedBy === 'RUNWAY' &&
          item.resourceId === strip &&
          item.status === 'ACTIVE' &&
          item.issuedTick <= world.tick &&
          world.tick < item.expiresTick
        );
      })
    );
  }
  resourceForDirection(directionId: string): string {
    const direction = this.directions.get(directionId);
    if (!direction) throw new Error(`Unknown runway direction: ${directionId}`);
    return this.strips.get(direction.physicalRunwayId)!.protectedZoneId;
  }
  authorizeDeparture(
    world: WorldState,
    aircraft: AircraftInstance,
    action: 'LINE_UP' | 'TAKEOFF',
    directionId: string,
    entryNodeId: string,
    requestId: string,
    durationTicks: number,
    emit: Emit,
  ): void {
    assertTickCount(durationTicks);
    const direction = this.getDirection(directionId);
    const strip = this.getPhysicalRunway(direction.physicalRunwayId);
    if (
      !durationTicks ||
      aircraft.assignedRunwayDirectionId !== directionId ||
      !direction.departureEntryNodeIds.includes(entryNodeId) ||
      aircraft.phase !== (action === 'LINE_UP' ? 'HOLD_SHORT' : 'LINE_UP') ||
      aircraft.flightMode !== 'SURFACE' ||
      aircraft.groundSpeedMps !== 0 ||
      aircraft.airSpeedMps !== 0 ||
      aircraft.verticalSpeedMps !== 0 ||
      aircraft.activeClearanceIds.length ||
      !aircraft.activeReservationIds.some((id) => {
        const item = world.reservations[id];
        return (
          item?.requestId === requestId &&
          item.aircraftId === aircraft.id &&
          item.resourceId === strip.protectedZoneId &&
          item.status === 'ACTIVE' &&
          item.releasePolicy === 'EXPLICIT' &&
          item.startsTick <= world.tick
        );
      })
    )
      throw new Error(
        'Departure authority requires a stopped handoff and retained runway protection',
      );
    const id = `runway:${action.toLowerCase()}:${aircraft.id}`;
    world.clearances[id] = {
      id,
      aircraftId: aircraft.id,
      issuedBy: 'RUNWAY',
      action,
      resourceId: strip.id,
      runwayDirectionId: directionId,
      locationNodeId: entryNodeId,
      issuedTick: world.tick,
      expiresTick: world.tick + durationTicks,
      status: 'ACTIVE',
    };
    aircraft.activeClearanceIds.push(id);
    emit({
      type: action === 'LINE_UP' ? 'LINEUP_CLEARED' : 'TAKEOFF_CLEARED',
      aircraftId: aircraft.id,
      resourceId: strip.id,
    });
  }
  hasDepartureClearance(
    world: WorldState,
    aircraft: AircraftInstance,
    action: 'LINE_UP' | 'TAKEOFF',
    directionId: string,
    entryNodeId: string,
  ): boolean {
    const direction = this.getDirection(directionId);
    return (
      aircraft.assignedRunwayDirectionId === directionId &&
      direction.departureEntryNodeIds.includes(entryNodeId) &&
      aircraft.activeClearanceIds.some((id) => {
        const item = world.clearances[id];
        return (
          item?.aircraftId === aircraft.id &&
          item.action === action &&
          item.issuedBy === 'RUNWAY' &&
          item.status === 'ACTIVE' &&
          item.resourceId === direction.physicalRunwayId &&
          item.runwayDirectionId === directionId &&
          item.locationNodeId === entryNodeId &&
          item.issuedTick <= world.tick &&
          world.tick < item.expiresTick
        );
      })
    );
  }
  getCrossing(
    id: string,
  ): RunwayCrossingDefinition & { runwayResourceId: string } {
    const crossing = this.crossings.get(id);
    if (!crossing) throw new Error(`Unknown runway crossing: ${id}`);
    return {
      ...structuredClone(crossing),
      runwayResourceId: this.strips.get(crossing.physicalRunwayId)!
        .protectedZoneId,
    };
  }
  scheduleCrossing(
    tick: number,
    request: CrossingRequest,
    world: WorldState,
  ): void {
    assertTickCount(request.validForTicks);
    assertTickCount(tick + request.validForTicks);
    if (
      !request.id ||
      this.usedIds.has(request.id) ||
      !request.validForTicks ||
      !Object.hasOwn(world.aircraft, request.aircraftId) ||
      ![...this.crossings.values()].some(
        (crossing) =>
          crossing.physicalRunwayId === request.physicalRunwayId &&
          crossing.entryNodeId === request.entryNodeId,
      )
    )
      throw new Error('Invalid or duplicate runway crossing request');
    this.pending.set(request.id, {
      ...structuredClone(request),
      requestedTick: tick,
      announced: false,
    });
    this.usedIds.add(request.id);
  }
  prepare(world: WorldState, emit: Emit): void {
    for (const request of [...this.pending.values()].sort(
      (a, b) =>
        a.requestedTick - b.requestedTick ||
        compareIds(a.aircraftId, b.aircraftId) ||
        compareIds(a.id, b.id),
    )) {
      if (request.requestedTick > world.tick) continue;
      if (!request.announced) {
        emit({
          type: 'RUNWAY_CROSSING_REQUESTED',
          aircraftId: request.aircraftId,
          resourceId: request.physicalRunwayId,
          details: { requestId: request.id, entryNodeId: request.entryNodeId },
        });
        request.announced = true;
      }
      if (world.tick >= request.requestedTick + request.validForTicks) {
        this.pending.delete(request.id);
        emit({
          type: 'RUNWAY_CROSSING_REQUEST_EXPIRED',
          aircraftId: request.aircraftId,
          resourceId: request.physicalRunwayId,
          reasonCode: 'PERMISSION_WINDOW_EXPIRED',
        });
      }
    }
  }
  getPendingRequests(tick: number): CrossingRequestSnapshot[] {
    return [...this.pending.values()]
      .filter((request) => request.requestedTick + request.validForTicks > tick)
      .sort(
        (a, b) => a.requestedTick - b.requestedTick || compareIds(a.id, b.id),
      )
      .map((request) => ({
        id: request.id,
        aircraftId: request.aircraftId,
        physicalRunwayId: request.physicalRunwayId,
        entryNodeId: request.entryNodeId,
        requestedTick: request.requestedTick,
        expiresTick: request.requestedTick + request.validForTicks,
        status: request.requestedTick > tick ? 'SCHEDULED' : 'PENDING',
      }));
  }
  eligible(
    aircraftId: string,
    crossingId: string,
    tick: number,
    durationTicks: number,
  ): PendingCrossing | undefined {
    const crossing = this.getCrossing(crossingId);
    const candidate = [...this.pending.values()]
      .filter(
        (request) =>
          request.aircraftId === aircraftId &&
          request.physicalRunwayId === crossing.physicalRunwayId &&
          request.entryNodeId === crossing.entryNodeId &&
          request.requestedTick <= tick &&
          request.requestedTick + request.validForTicks >= tick + durationTicks,
      )
      .sort(
        (a, b) => a.requestedTick - b.requestedTick || compareIds(a.id, b.id),
      )[0];
    return candidate ? structuredClone(candidate) : undefined;
  }
  authorize(
    world: WorldState,
    aircraft: AircraftInstance,
    crossingId: string,
    durationTicks: number,
    reservations: readonly Reservation[],
    emit: Emit,
  ): Clearance {
    const crossing = this.getCrossing(crossingId);
    const request = this.eligible(
      aircraft.id,
      crossingId,
      world.tick,
      durationTicks,
    );
    if (
      !request ||
      aircraft.groundSpeedMps !== 0 ||
      aircraft.phase !== 'HOLD_SHORT' ||
      aircraft.flightMode !== 'SURFACE' ||
      distance(aircraft.pose.position, this.holds.get(crossing.id)!) > 1e-6 ||
      ![crossing.runwayResourceId, crossing.conflictZoneId].every(
        (resourceId) =>
          reservations.some(
            (reservation) =>
              reservation.aircraftId === aircraft.id &&
              reservation.resourceId === resourceId &&
              reservation.status === 'ACTIVE' &&
              reservation.releasePolicy === 'EXPLICIT',
          ),
      )
    )
      throw new Error(
        'Crossing authority requires a scoped request, hold, and retained runway reservation',
      );
    const clearance: Clearance = {
      id: `runway:clearance:${request.id}`,
      aircraftId: aircraft.id,
      issuedBy: 'RUNWAY',
      action: 'RUNWAY_CROSS',
      resourceId: crossing.physicalRunwayId,
      locationNodeId: crossing.entryNodeId,
      issuedTick: world.tick,
      expiresTick: request.requestedTick + request.validForTicks,
      status: 'ACTIVE',
    };
    world.clearances[clearance.id] = clearance;
    aircraft.activeClearanceIds.push(clearance.id);
    this.pending.delete(request.id);
    emit({
      type: 'RUNWAY_CROSSING_CLEARED',
      aircraftId: aircraft.id,
      resourceId: crossing.physicalRunwayId,
      details: { clearanceId: clearance.id, entryNodeId: crossing.entryNodeId },
    });
    return clearance;
  }
  hasClearance(
    world: WorldState,
    aircraft: AircraftInstance,
    crossingId: string,
  ): boolean {
    const crossing = this.getCrossing(crossingId);
    return aircraft.activeClearanceIds.some((id) => {
      const clearance = world.clearances[id];
      return (
        clearance?.aircraftId === aircraft.id &&
        clearance.issuedBy === 'RUNWAY' &&
        clearance.action === 'RUNWAY_CROSS' &&
        clearance.resourceId === crossing.physicalRunwayId &&
        clearance.locationNodeId === crossing.entryNodeId &&
        clearance.status === 'ACTIVE' &&
        clearance.issuedTick <= world.tick &&
        world.tick < clearance.expiresTick
      );
    });
  }
}
