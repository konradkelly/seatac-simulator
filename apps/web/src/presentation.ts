import type { DomainEvent, WaitReason } from '../../../src/contracts.js';

export const waitLabels: Record<WaitReason, string> = {
  NONE: 'Following the assigned taxi route.',
  CLEARANCE_REQUIRED: 'Waiting for ground control taxi clearance.',
  TAXI_SEGMENT_BUSY: 'Intersection reserved by another aircraft.',
  RUNWAY_SLOT: 'Taxi complete. Holding for a future runway assignment.',
  RUNWAY_CROSSING: 'Waiting for runway crossing clearance.',
  STAND_UNAVAILABLE: 'Waiting for an available stand.',
  PUSHBACK_BLOCKED: 'Pushback corridor is occupied.',
  SERVICE_INCOMPLETE: 'Turnaround service is incomplete.',
  ROUTE_UNAVAILABLE: 'No compatible connected route is available.',
};
const eventLabels: Record<string, string> = {
  AIRCRAFT_HOLDING: 'Holding',
  TAXI_CLEARANCE_ISSUED: 'Taxi clearance issued',
  TAXI_STARTED: 'Taxi started',
  RESERVATION_GRANTED: 'Intersection reserved',
  RESERVATION_RELEASED: 'Intersection released',
  TAXI_ROUTE_COMPLETED: 'Stopped at destination',
  TAXI_CLEARANCE_EXPIRED: 'Taxi clearance expired',
};
export function elapsed(tick: number): string {
  return `${String(Math.floor(tick / 600)).padStart(2, '0')}:${((tick % 600) / 10).toFixed(1).padStart(4, '0')}`;
}
export function eventText(event: DomainEvent): string {
  return (
    eventLabels[event.type] ?? event.type.toLowerCase().replaceAll('_', ' ')
  );
}
