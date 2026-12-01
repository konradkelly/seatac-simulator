import type {
  DomainEvent,
  FlightPhase,
  WaitReason,
} from '../../../src/contracts.js';
import type { RunwayConfiguration } from '../../../packages/simulation/src/runway.js';

export const waitLabels: Record<WaitReason, string> = {
  NONE: 'Following the assigned taxi route.',
  CLEARANCE_REQUIRED: 'Waiting for ground control taxi clearance.',
  TAXI_SEGMENT_BUSY: 'Taxi route reserved by another operation.',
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
  RESERVATION_GRANTED: 'Resource reserved',
  RESERVATION_RELEASED: 'Resource released',
  TAXI_ROUTE_COMPLETED: 'Stopped at destination',
  TAXI_CLEARANCE_EXPIRED: 'Taxi clearance expired',
  RUNWAY_CROSSING_REQUESTED: 'Runway crossing requested',
  RUNWAY_CROSSING_CLEARED: 'Runway crossing cleared',
  RUNWAY_CROSSING_REQUEST_EXPIRED: 'Crossing request expired',
  RUNWAY_ENTRY: 'Runway protected zone entered',
  RUNWAY_VACATED: 'Full aircraft clear of runway',
  LANDING_CLEARED: 'Landing cleared',
  FINAL_APPROACH_STARTED: 'Final approach started',
  FLARE_STARTED: 'Flare started',
  TOUCHDOWN: 'Touchdown',
  RUNWAY_EXIT_STARTED: 'Runway exit started',
  ARRIVAL_SLICE_COMPLETED: 'Stopped clear of runway',
  GO_AROUND_INITIATED: 'Go-around; runway unavailable',
  FLIGHT_EXITED: 'Exited demo airspace',
  GROUND_HANDOFF_COMPLETED: 'Transferred to ground control',
  STAND_ASSIGNED: 'Stand assigned',
  TAXI_IN_STARTED: 'Taxi to ramp started',
  RAMP_HANDOFF_COMPLETED: 'Stopped at ramp boundary; handoff complete',
  RAMP_CLEARANCE_ISSUED: 'Ramp permission issued',
  RAMP_IN_STARTED: 'Stand lead-in started',
  AIRCRAFT_PARKED: 'Parked at stand',
  TURNAROUND_STARTED: 'Turnaround started',
  SERVICE_TASK_STARTED: 'Service started',
  SERVICE_TASK_COMPLETED: 'Service completed',
  AIRCRAFT_READY: 'All services complete; ready for pushback',
  PUSHBACK_CLEARED: 'Ramp pushback permission issued',
  TUG_ATTACHED: 'Tug connected; checks started',
  PUSHBACK_STARTED: 'Reverse pushback started',
  PUSHBACK_STOPPED: 'Stopped at pushback endpoint',
  TUG_DISCONNECTED: 'Tug disconnected',
  STAND_VACATED: 'Full aircraft clear of stand',
  PUSHBACK_COMPLETED: 'Pushback complete; awaiting taxi-out',
  DEPARTURE_RAMP_HANDOFF: 'Transferred to outbound ramp control',
  DEPARTURE_RUNWAY_ASSIGNED: 'Departure runway assigned',
  RAMP_OUT_CLEARED: 'Outbound ramp permission issued',
  RAMP_OUT_STARTED: 'Outbound ramp movement started',
  DEPARTURE_GROUND_HANDOFF: 'Stopped for outbound ground handoff',
  TAXI_OUT_CLEARED: 'Taxi-out permission issued',
  TAXI_OUT_STARTED: 'Taxi-out started',
  DEPARTURE_RAMP_VACATED: 'Full aircraft clear; ramp protection released',
  DEPARTURE_HOLD_SHORT: 'Stopped at runway hold; entry not authorized',
  DEPARTURE_RUNWAY_HANDOFF: 'Transferred to runway control',
  DEPARTURE_RUNWAY_WAITING: 'Runway occupied; holding short',
  LINEUP_CLEARED: 'Runway line-up permission issued',
  LINEUP_STARTED: 'Runway lineup started',
  DEPARTURE_GROUND_VACATED: 'Full aircraft clear; taxi lanes released',
  LINEUP_COMPLETE: 'Lined up and stopped; awaiting takeoff permission',
  TAKEOFF_CLEARED: 'Takeoff permission issued',
  TAKEOFF_ROLL_STARTED: 'Takeoff roll started',
  AIRCRAFT_LIFTOFF: 'Airborne; initial climb started',
  DEPARTURE_RUNWAY_VACATED:
    'Full aircraft beyond departure end; runway released',
  DEPARTURE_EXITED: 'Departure complete; aircraft left modeled area',
};
export function elapsed(tick: number): string {
  return `${String(Math.floor(tick / 600)).padStart(2, '0')}:${((tick % 600) / 10).toFixed(1).padStart(4, '0')}`;
}
export function eventText(event: DomainEvent): string {
  if (event.type.startsWith('SERVICE_TASK_'))
    return `${eventLabels[event.type] ?? event.type}: ${event.details?.taskLabel ?? event.details?.taskId ?? 'Service'}`;
  return (
    eventLabels[event.type] ?? event.type.toLowerCase().replaceAll('_', ' ')
  );
}
export function phaseLabel(phase: FlightPhase): string {
  return phase
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/^./, (letter) => letter.toUpperCase());
}
export function resourceLabel(
  id: string,
  runways?: RunwayConfiguration,
): string {
  const strip = runways?.physicalRunways.find(
    (item) => item.id === id || item.protectedZoneId === id,
  );
  if (strip) return `Runway ${strip.directionIds.join(' / ')}`;
  if (runways?.crossings.some((item) => item.conflictZoneId === id))
    return 'Runway crossing';
  if (id === 'ARRIVAL_TAXILANE') return 'Arrival taxi lane';
  if (id === 'ARRIVAL_RAMP_LANE') return 'Ramp lead-in lane';
  if (id === 'DEPARTURE_RAMP_LANE') return 'Outbound ramp lane';
  if (id === 'DEPARTURE_TAXILANE') return 'Outbound taxi lane';
  if (id === 'DEPARTURE_HOLD') return 'Departure runway hold';
  if (id === 'PUSHBACK_CORRIDOR_A1') return 'DEMO-A1 pushback corridor';
  if (id === 'ARRIVAL_STAND_A1' || id === 'DEMO-A1') return 'Stand DEMO-A1';
  return id === 'DEMO_INTERSECTION' ? 'Shared taxi intersection' : id;
}
