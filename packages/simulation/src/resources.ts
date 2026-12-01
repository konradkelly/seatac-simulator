import type { ConflictZone, Reservation } from '../../../src/contracts.js';
import { assertTickCount } from './clock.js';

export interface ResourceRequest {
  id: string;
  aircraftId: string;
  resourceIds: readonly string[];
  requestedTick: number;
  priority: number;
  startsTick: number;
  endsTick: number;
  /** Conservative movement protection: block all other bookings until explicit release. */
  retainUntilReleased?: boolean;
  /** Acquire additional resources alongside this aircraft's existing retained operation. */
  continuesRequestId?: string;
}

export type ResourceDecision =
  | { requestId: string; granted: true; reservations: Reservation[] }
  | {
      requestId: string;
      granted: false;
      reasonCode: 'RESOURCE_BUSY';
      blockingReservationId: string;
    };

/** Locale-independent ordering; lower numeric priorities run first. */
export function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareRequests(
  a: Pick<ResourceRequest, 'priority' | 'requestedTick' | 'aircraftId' | 'id'>,
  b: Pick<ResourceRequest, 'priority' | 'requestedTick' | 'aircraftId' | 'id'>,
): number {
  return (
    a.priority - b.priority ||
    a.requestedTick - b.requestedTick ||
    compareIds(a.aircraftId, b.aircraftId) ||
    compareIds(a.id, b.id)
  );
}

/** Logical allocations only. A reservation never grants runway entry permission. */
export class ResourceArbiter {
  private readonly zones = new Map<string, Set<string>>();
  private readonly reservations = new Map<string, Reservation>();
  private readonly grantedRequests = new Set<string>();
  private currentTick = 0;
  private sequence = 0;

  constructor(zones: readonly ConflictZone[]) {
    for (const zone of zones) {
      if (!zone.id || this.zones.has(zone.id))
        throw new Error('Conflict zone IDs must be unique and nonempty');
      this.zones.set(zone.id, new Set(zone.incompatibleWith));
    }
    for (const conflicts of this.zones.values()) {
      for (const id of conflicts) {
        if (!this.zones.has(id))
          throw new Error(`Unknown incompatible zone: ${id}`);
      }
    }
  }

  validateRequest(request: ResourceRequest): void {
    if (
      request.retainUntilReleased !== undefined &&
      typeof request.retainUntilReleased !== 'boolean'
    )
      throw new Error('Invalid retention policy');
    if (!request.id || !request.aircraftId)
      throw new Error('Request and aircraft IDs are required');
    assertTickCount(request.requestedTick);
    assertTickCount(request.startsTick);
    assertTickCount(request.endsTick);
    if (!Number.isSafeInteger(request.priority))
      throw new RangeError('Priority must be a safe integer');
    if (
      request.requestedTick > this.currentTick ||
      request.startsTick < this.currentTick ||
      request.endsTick <= request.startsTick
    )
      throw new RangeError('Invalid reservation interval or request tick');
    if (this.grantedRequests.has(request.id))
      throw new Error(`Request already granted: ${request.id}`);
    if (request.retainUntilReleased && request.startsTick !== this.currentTick)
      throw new RangeError(
        'Explicit-release claims must start at the current tick',
      );
    if (
      !request.resourceIds.length ||
      new Set(request.resourceIds).size !== request.resourceIds.length
    ) {
      throw new Error('Resource IDs must be nonempty and unique');
    }
    for (const id of request.resourceIds) {
      if (!this.zones.has(id)) throw new Error(`Unknown resource: ${id}`);
    }
    if (request.continuesRequestId !== undefined) {
      const parent = [...this.reservations.values()].filter(
        (item) =>
          item.requestId === request.continuesRequestId &&
          item.status === 'ACTIVE',
      );
      if (
        !request.continuesRequestId ||
        !request.retainUntilReleased ||
        !parent.length ||
        parent.some(
          (item) =>
            item.aircraftId !== request.aircraftId ||
            item.releasePolicy !== 'EXPLICIT' ||
            request.resourceIds.includes(item.resourceId),
        )
      )
        throw new Error(
          'Continuation requires an owned retained bundle and distinct additional resources',
        );
    }
  }

  /** Validate the entire batch before mutation, then grant each bundle all-or-nothing. */
  reserveBatch(requests: readonly ResourceRequest[]): ResourceDecision[] {
    const ids = new Set<string>();
    for (const request of requests) {
      this.validateRequest(request);
      if (ids.has(request.id))
        throw new Error(`Duplicate request: ${request.id}`);
      ids.add(request.id);
    }
    return [...requests]
      .sort(compareRequests)
      .map((request): ResourceDecision => {
        const blocking = [...this.reservations.values()].find(
          (reservation) =>
            (reservation.status === 'ACTIVE' ||
              reservation.status === 'SCHEDULED') &&
            reservation.requestId !== request.continuesRequestId &&
            (request.retainUntilReleased ||
              reservation.releasePolicy === 'EXPLICIT' ||
              (request.startsTick < reservation.endsTick &&
                reservation.startsTick < request.endsTick)) &&
            request.resourceIds.some((id) =>
              this.conflicts(id, reservation.resourceId),
            ),
        );
        if (blocking)
          return {
            requestId: request.id,
            granted: false,
            reasonCode: 'RESOURCE_BUSY',
            blockingReservationId: blocking.id,
          };
        const granted = [...request.resourceIds]
          .sort(compareIds)
          .map((resourceId): Reservation => ({
            id: `reservation-${this.sequence++}`,
            aircraftId: request.aircraftId,
            resourceId,
            startsTick: request.startsTick,
            endsTick: request.endsTick,
            status:
              request.startsTick === this.currentTick ? 'ACTIVE' : 'SCHEDULED',
            requestId: request.id,
            ...(request.retainUntilReleased
              ? { releasePolicy: 'EXPLICIT' as const }
              : {}),
            ...(request.continuesRequestId
              ? { continuesRequestId: request.continuesRequestId }
              : {}),
          }));
        for (const reservation of granted)
          this.reservations.set(reservation.id, reservation);
        this.grantedRequests.add(request.id);
        return {
          requestId: request.id,
          granted: true,
          reservations: structuredClone(granted),
        };
      });
  }

  /** Half-open intervals [start, end); expiry frees a logical booking, not physical occupancy. */
  advanceTo(tick: number): Reservation[] {
    assertTickCount(tick);
    if (tick < this.currentTick)
      throw new RangeError('Cannot move resource clock backwards');
    this.currentTick = tick;
    const changed: Reservation[] = [];
    for (const reservation of this.reservations.values()) {
      if (reservation.status !== 'ACTIVE' && reservation.status !== 'SCHEDULED')
        continue;
      if (reservation.releasePolicy === 'EXPLICIT') continue;
      const status =
        tick >= reservation.endsTick
          ? 'EXPIRED'
          : tick >= reservation.startsTick
            ? 'ACTIVE'
            : 'SCHEDULED';
      if (status !== reservation.status) {
        reservation.status = status;
        changed.push(structuredClone(reservation));
      }
    }
    return changed;
  }

  releaseRequest(requestId: string): Reservation[] {
    if (!this.grantedRequests.has(requestId))
      throw new Error(`Unknown granted request: ${requestId}`);
    const released: Reservation[] = [];
    for (const reservation of this.reservations.values()) {
      if (
        reservation.requestId === requestId &&
        (reservation.status === 'ACTIVE' || reservation.status === 'SCHEDULED')
      ) {
        reservation.status = 'RELEASED';
        released.push(structuredClone(reservation));
      }
    }
    return released;
  }

  /** Release route protection while retaining an occupied stand from the same atomic grant. */
  releaseResources(
    requestId: string,
    resourceIds: readonly string[],
  ): Reservation[] {
    if (
      !this.grantedRequests.has(requestId) ||
      !resourceIds.length ||
      new Set(resourceIds).size !== resourceIds.length
    )
      throw new Error('Invalid partial resource release');
    const selected = resourceIds.map((resourceId) =>
      [...this.reservations.values()].find(
        (reservation) =>
          reservation.requestId === requestId &&
          reservation.resourceId === resourceId &&
          (reservation.status === 'ACTIVE' ||
            reservation.status === 'SCHEDULED'),
      ),
    );
    if (selected.some((reservation) => !reservation))
      throw new Error(
        'Resource release requires live claims from the nominated request',
      );
    for (const reservation of selected) reservation!.status = 'RELEASED';
    return structuredClone(selected as Reservation[]);
  }

  getReservations(): Reservation[] {
    return structuredClone([...this.reservations.values()]);
  }

  private conflicts(a: string, b: string): boolean {
    return a === b || this.zones.get(a)!.has(b) || this.zones.get(b)!.has(a);
  }
}
