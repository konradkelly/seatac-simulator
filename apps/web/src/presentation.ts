import type {
  AircraftInstance,
  DomainEvent,
  FlightPhase,
  WaitReason,
} from '../../../src/contracts.js';
import type { RunwayConfiguration } from '../../../packages/simulation/src/runway.js';
import type { EngineConfiguration } from '../../../packages/simulation/src/engine.js';
import { getFlights } from '../../../packages/simulation/src/flights.js';
import type { FlightConfiguration } from '../../../packages/simulation/src/flights.js';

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
  ARRIVAL_ENTERED: 'Entered at the approach fix',
  ARRIVAL_ENTRY_DELAYED: 'Entry delayed',
  ARRIVAL_HOLDING_STARTED: 'Entered the holding pattern',
  ARRIVAL_HOLDING_COMPLETED: 'Left the holding pattern',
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
  const standNumber = /^(?:ARRIVAL_STAND_|DEMO-)(A\d+)$/.exec(id)?.[1];
  if (standNumber) return `Stand DEMO-${standNumber}`;
  const corridor = /^PUSHBACK_CORRIDOR_(A\d+)$/.exec(id)?.[1];
  if (corridor) return `DEMO-${corridor} pushback corridor`;
  return resourceLabels[id] ?? id;
}
const resourceLabels: Record<string, string> = {
  APPROACH_FIX_19: 'Approach fix and holding pattern',
  RUNWAY_EXIT_HOLD: 'Runway exit hold',
  ARRIVAL_TAXILANE: 'Arrival taxi lane',
  ARRIVAL_RAMP_LANE: 'Ramp lead-in lane',
  DEPARTURE_RAMP_LANE: 'Outbound ramp lane',
  DEPARTURE_TAXILANE: 'Outbound taxi lane',
  DEPARTURE_HOLD: 'Departure runway hold',
  DEMO_INTERSECTION: 'Shared taxi intersection',
};

/** Distinct hues assigned by scenario order, so each aircraft keeps its color everywhere. */
const aircraftColors = [
  '#65dfcd',
  '#f5bf75',
  '#b9a5ff',
  '#7fbcff',
  '#ff9fb6',
  '#b9e07f',
];
/** Scripted bookings and system events, which are not aircraft. */
export const neutralColor = '#9db3c1';
export interface RosterEntry {
  id: string;
  callsign: string;
  color: string;
  entryTick: number;
}
/** Everyone expected in the scenario, including flights that have not entered yet. */
export function getRoster(config: EngineConfiguration): RosterEntry[] {
  return [
    ...(config.surface?.journeys ?? []).map((item) => ({
      id: item.aircraftId,
      callsign: item.callsign,
      entryTick: 0,
    })),
    ...getFlights(config).map(({ arrival }) => ({
      id: arrival.aircraftId,
      callsign: arrival.callsign,
      entryTick: arrival.sequencing?.entryTick ?? 0,
    })),
  ].map((item, index) => ({
    ...item,
    color: aircraftColors[index % aircraftColors.length]!,
  }));
}
export function colorOf(
  roster: readonly RosterEntry[],
  id: string | undefined,
): string {
  return roster.find((item) => item.id === id)?.color ?? neutralColor;
}

const stages: readonly { label: string; phases: readonly FlightPhase[] }[] = [
  {
    label: 'Approach',
    phases: ['SPAWNING_INBOUND', 'ARRIVAL_SEQUENCING', 'APPROACH', 'FINAL'],
  },
  { label: 'Landing', phases: ['FLARE', 'ROLLOUT', 'RUNWAY_EXIT'] },
  { label: 'Taxi in', phases: ['TAXI_IN', 'RAMP_IN'] },
  { label: 'Stand', phases: ['AT_STAND', 'TURNAROUND', 'READY_FOR_PUSHBACK'] },
  {
    label: 'Taxi out',
    phases: ['PUSHBACK', 'RAMP_OUT', 'TAXI_OUT', 'HOLD_SHORT'],
  },
  { label: 'Takeoff', phases: ['LINE_UP', 'TAKEOFF_ROLL', 'INITIAL_CLIMB'] },
];
/** Lifecycle position among the stages this flight actually models. */
export function flightProgress(
  flight: FlightConfiguration,
  phase: FlightPhase | undefined,
): { labels: string[]; current: number } {
  const count = flight.departure
    ? 6
    : flight.turnaroundPushback
      ? 5
      : flight.arrivalGround
        ? 4
        : 3;
  return {
    labels: stages.slice(0, count).map((stage) => stage.label),
    current:
      phase === undefined
        ? -1
        : phase === 'EXITED'
          ? count
          : stages.findIndex((stage) => stage.phases.includes(phase)),
  };
}

/** Waiting on a controller or another aircraft, rather than on its own services. */
export function isHolding(aircraft: AircraftInstance): boolean {
  return (
    aircraft.phase !== 'EXITED' &&
    aircraft.phase !== 'GO_AROUND' &&
    aircraft.waitReason !== 'NONE' &&
    aircraft.waitReason !== 'SERVICE_INCOMPLETE'
  );
}

/** Landing gear retracts after takeoff and comes down on the way in. */
export function gearDown(aircraft: AircraftInstance): boolean {
  if (aircraft.flightMode !== 'AIR') return true;
  const heightM = aircraft.pose.position.upM;
  if (aircraft.phase === 'INITIAL_CLIMB') return heightM < 15;
  return (
    ['APPROACH', 'FINAL', 'FLARE'].includes(aircraft.phase) && heightM < 350
  );
}

/** A few words for map labels and list rows. */
export function shortStatus(aircraft: AircraftInstance): string {
  if (aircraft.phase === 'ARRIVAL_SEQUENCING') return 'Holding pattern';
  if (aircraft.phase === 'TURNAROUND') return 'Servicing';
  if (aircraft.phase === 'EXITED') return 'Departed';
  if (
    (aircraft.phase === 'TAXI_IN' || aircraft.phase === 'TAXI_OUT') &&
    isHolding(aircraft)
  )
    return 'Waiting to taxi';
  return phaseLabel(aircraft.phase);
}

/** One sentence on what the aircraft is doing, or what it is waiting for. */
export function statusText(
  aircraft: AircraftInstance,
  flight: FlightConfiguration | undefined,
): string {
  const { phase, waitReason } = aircraft;
  const waitingForClearance = waitReason === 'CLEARANCE_REQUIRED';
  if (!flight)
    return phase === 'HOLD_SHORT' && waitReason === 'NONE'
      ? 'Waiting to evaluate taxi permission at the next tick.'
      : waitLabels[waitReason];
  const stand = aircraft.assignedStandId;
  const runway = aircraft.assignedRunwayDirectionId;
  switch (phase) {
    case 'ARRIVAL_SEQUENCING':
      return 'Flying the holding pattern until the runway and its exit are free. The next landing decision is made back at the approach fix.';
    case 'GO_AROUND':
      return 'Climbing away because the runway is unavailable.';
    case 'TAXI_IN':
      if (!flight.arrivalGround)
        return 'Stopped clear of the runway. This scenario ends before the stand.';
      if (waitReason === 'STAND_UNAVAILABLE')
        return `Stopped clear of the runway. Stand ${flight.arrivalGround.stand.id} is still occupied.`;
      return waitReason === 'NONE'
        ? 'Taxiing to the ramp boundary under ground control.'
        : waitLabels[waitReason];
    case 'RAMP_IN':
      return waitingForClearance
        ? 'Stopped at the ramp boundary, waiting for ramp permission.'
        : `Following the ramp lead-in to ${stand}.`;
    case 'AT_STAND':
      return `Parked at ${stand}. The stand remains occupied.`;
    case 'TURNAROUND':
      return 'Parked while the required service tasks finish.';
    case 'READY_FOR_PUSHBACK':
      if (aircraft.pushbackStatus === 'ATTACHED')
        return 'Tug connected. Completing checks before reversing.';
      return waitReason === 'PUSHBACK_BLOCKED'
        ? 'Ready for departure; the pushback corridor or lanes are occupied.'
        : 'All services complete. Waiting for ramp pushback permission.';
    case 'PUSHBACK':
      return aircraft.pushbackStatus === 'DISCONNECTING'
        ? 'Stopped at the pushback endpoint. Disconnecting the tug.'
        : 'Reversing along the protected pushback path.';
    case 'RAMP_OUT':
      if (!flight.departureGround)
        return 'Pushback complete. Stopped at the taxi-ready position; this scenario ends here.';
      if (waitReason === 'TAXI_SEGMENT_BUSY')
        return 'Outbound route occupied. Holding at the protected pushback endpoint.';
      return waitingForClearance
        ? 'Waiting for ramp permission to leave the pushback endpoint.'
        : 'Following the outbound ramp route.';
    case 'TAXI_OUT':
      return waitingForClearance
        ? 'Stopped at the ramp boundary, waiting for ground taxi clearance.'
        : 'Taxiing to the runway hold under ground control.';
    case 'HOLD_SHORT':
      return `Holding short of runway ${runway}. Line-up and takeoff permission have not been issued.`;
    case 'LINE_UP':
      return waitingForClearance
        ? 'Lined up and stopped. Waiting for separate takeoff permission; the runway remains protected.'
        : 'Entering the runway under line-up permission. Takeoff is not yet authorized.';
    case 'TAKEOFF_ROLL':
      return 'Takeoff cleared. Accelerating along the runway centerline.';
    case 'INITIAL_CLIMB':
      return aircraft.activeReservationIds.length
        ? 'Climbing out. Runway protection remains held until the full aircraft clears the departure end.'
        : 'Climbing beyond the runway. Runway protection has been released.';
    case 'EXITED':
      return 'Flight complete. The aircraft has left the modeled area.';
    default:
      return `${phaseLabel(phase)} on the modeled arrival path to runway ${runway}.`;
  }
}

/** Why an expected flight is not on the map yet. */
export function inboundText(entry: RosterEntry, tick: number): string {
  return tick < entry.entryTick || tick === 0
    ? `Due ${elapsed(entry.entryTick)}`
    : 'Entry delayed: approach fix occupied';
}
