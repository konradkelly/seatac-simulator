import { useMemo, useState } from 'react';
import type { FlightPhase } from '../../../src/contracts.js';
import type {
  DebugSnapshot,
  DebugScenarioId,
} from '../../../packages/shared/src/simulation-protocol.js';
import {
  debugScenarioOptions,
  getDebugScenario,
} from '../../../packages/simulation/src/debug-scenarios.js';
import type { CameraMode } from './Scene.js';
import { mpsToKnots } from '../../../packages/shared/src/units.js';
import { Icon } from './Icon.js';
import {
  elapsed,
  eventText,
  resourceLabel,
  waitLabels,
  phaseLabel,
} from './presentation.js';

interface DataProps {
  snapshot: DebugSnapshot | null;
  selected: string;
  select: (id: string) => void;
}

export function TrafficPanel({ snapshot, selected, select }: DataProps) {
  const aircraft = Object.values(snapshot?.state.aircraft ?? {});
  return (
    <>
      <p className="panel-intro">
        Live positions and operating states. Select an aircraft to inspect its
        permissions and route.
      </p>
      <div className="traffic-summary">
        <div>
          <strong>{aircraft.length}</strong>
          <span>Aircraft</span>
        </div>
        <div>
          <strong>
            {
              aircraft.filter(
                (item) => item.groundSpeedMps > 0 && item.phase !== 'EXITED',
              ).length
            }
          </strong>
          <span>Moving</span>
        </div>
        <div>
          <strong>
            {
              aircraft.filter(
                (item) =>
                  item.groundSpeedMps === 0 && item.flightMode !== 'AIR',
              ).length
            }
          </strong>
          <span>Stopped</span>
        </div>
      </div>
      <div className="aircraft-list" aria-label="Select aircraft">
        {aircraft.map((item) => (
          <button
            key={item.id}
            className={`aircraft-row ${item.id === selected ? 'selected' : ''}`}
            onClick={() => select(item.id)}
            aria-label={`Inspect ${item.callsign}`}
          >
            <span className={item.id === 'SIM101' ? 'text-teal' : 'text-amber'}>
              <Icon name="aircraft" />
            </span>
            <span>
              <strong>{item.callsign}</strong>
              <small>{phaseLabel(item.phase)}</small>
            </span>
            <span className="row-speed">
              {mpsToKnots(item.groundSpeedMps).toFixed(1)}
              <small>kt</small>
            </span>
          </button>
        ))}
      </div>
      <p className="panel-note">
        Updates come from the simulation clock. These are fictional flights, not
        live airport traffic. Speeds are ground speed in knots (kt).
      </p>
    </>
  );
}

export function AircraftPanel({
  snapshot,
  selected,
  requestCrossing,
}: DataProps & { requestCrossing: (id: string) => void }) {
  const state = snapshot?.state;
  const definition = useMemo(
    () => getDebugScenario(state?.scenarioId ?? 'SYNTHETIC-TAXI-01').config,
    [state?.scenarioId],
  );
  const scenario = definition.surface!;
  const aircraft = state?.aircraft[selected];
  const aircraftType = scenario.aircraftTypes.find(
    (type) => type.typeId === aircraft?.aircraftTypeId,
  );
  if (!aircraft || !state)
    return <p className="panel-intro">Connecting to aircraft data…</p>;
  const departing = Boolean(
    definition.departureGround && aircraft.pushbackStatus === 'COMPLETE',
  );
  const route = aircraft.activeRouteId
    ? state.routes[aircraft.activeRouteId]
    : undefined;
  const clearance = Object.values(state.clearances).find(
    (item) =>
      item.aircraftId === selected &&
      item.action === 'TAXI' &&
      item.status === 'ACTIVE',
  );
  const landingClearance = Object.values(state.clearances).find(
    (item) => item.aircraftId === selected && item.action === 'LAND',
  );
  const lineupClearance = Object.values(state.clearances).find(
    (item) => item.aircraftId === selected && item.action === 'LINE_UP',
  );
  const takeoffClearance = Object.values(state.clearances).find(
    (item) => item.aircraftId === selected && item.action === 'TAKEOFF',
  );
  const taxiHistory = Object.values(state.clearances)
    .filter(
      (item) =>
        item.aircraftId === selected &&
        item.action === 'TAXI' &&
        (!departing || item.id.startsWith('departure-ground:')),
    )
    .at(-1);
  const rampClearance = Object.values(state.clearances)
    .filter(
      (item) =>
        item.aircraftId === selected &&
        item.action === 'RAMP_MOVE' &&
        (!departing || item.id.startsWith('departure-ground:')),
    )
    .at(-1);
  const pushbackClearance = Object.values(state.clearances).find(
    (item) => item.aircraftId === selected && item.action === 'PUSHBACK',
  );
  const crossingClearance = Object.values(state.clearances).find(
    (item) => item.aircraftId === selected && item.action === 'RUNWAY_CROSS',
  );
  const journey = scenario.journeys.find(
    (item) => item.aircraftId === selected,
  );
  const manual = state.scenarioId === 'SYNTHETIC-MANUAL-CROSSING-01';
  const runwayMessages: Partial<Record<FlightPhase, string>> = {
    LINE_UP:
      aircraft.waitReason === 'CLEARANCE_REQUIRED'
        ? 'Lined up and stopped. Waiting for separate takeoff permission; the runway remains protected.'
        : 'Entering the runway under line-up permission. Takeoff is not yet authorized.',
    TAKEOFF_ROLL: 'Takeoff cleared. Accelerating along the runway centerline.',
    INITIAL_CLIMB: aircraft.activeReservationIds.length
      ? 'Climbing out. Runway protection remains held until the full aircraft clears the departure end.'
      : 'Climbing beyond the runway. Runway protection has been released.',
    EXITED:
      'Departure complete. The aircraft has left the modeled area and released all resources.',
  };
  const departureMessage = !departing
    ? undefined
    : (runwayMessages[aircraft.phase] ??
      (aircraft.phase === 'HOLD_SHORT'
        ? `Holding short of runway ${aircraft.assignedRunwayDirectionId}. Line-up and takeoff permission have not been issued.`
        : aircraft.waitReason === 'TAXI_SEGMENT_BUSY'
          ? 'Outbound route occupied. Holding at the protected pushback endpoint.'
          : aircraft.phase === 'RAMP_OUT'
            ? aircraft.waitReason === 'NONE'
              ? 'Following the outbound ramp route.'
              : 'Waiting for ramp permission to leave the pushback endpoint.'
            : aircraft.waitReason === 'CLEARANCE_REQUIRED'
              ? 'Stopped at the ramp boundary, waiting for ground taxi clearance.'
              : 'Taxiing to the runway hold under ground control.'));
  const pending = snapshot?.crossingRequests.find(
    (request) => request.aircraftId === selected,
  );
  return (
    <>
      <div className="detail-title">
        <strong className={selected === 'SIM101' ? 'text-teal' : 'text-amber'}>
          {aircraft.callsign}
        </strong>
        <span className="phase-badge">{phaseLabel(aircraft.phase)}</span>
      </div>
      <p className="aircraft-type">
        {definition.arrival
          ? 'Synthetic narrowbody'
          : 'Synthetic test aircraft'}{' '}
        · {aircraftType?.lengthM}m length / {aircraftType?.wingspanM}m span
      </p>
      <div className="metric-grid">
        <div>
          <span className="label">GROUND SPEED</span>
          <strong>
            {mpsToKnots(aircraft.groundSpeedMps).toFixed(1)} <small>kt</small>
          </strong>
        </div>
        <div>
          <span className="label">ALTITUDE · ENU</span>
          <strong>
            {aircraft.pose.position.upM.toFixed(0)} <small>m</small>
          </strong>
        </div>
      </div>
      {definition.arrival && (
        <p className="panel-note">
          {mpsToKnots(definition.arrival.type.modeledApproachSpeedMps).toFixed(
            0,
          )}{' '}
          kt modeled approach · 3,000m fictional runway · no wind. Ground speed
          is shown in knots; aircraft performance is approximate.
        </p>
      )}
      <div className="constraint-box">
        <span className="label">
          {aircraft.waitReason === 'NONE'
            ? 'CURRENT ACTION'
            : 'REASON FOR HOLDING'}
        </span>
        <p>
          {departureMessage ??
            (aircraft.phase === 'HOLD_SHORT' && aircraft.waitReason === 'NONE'
              ? 'Waiting to evaluate taxi permission at the next tick.'
              : aircraft.phase === 'TURNAROUND'
                ? 'Parked while the required service tasks finish.'
                : aircraft.phase === 'READY_FOR_PUSHBACK'
                  ? aircraft.pushbackStatus === 'ATTACHED'
                    ? 'Tug connected. Completing checks before reversing.'
                    : aircraft.waitReason === 'PUSHBACK_BLOCKED'
                      ? 'Ready for departure; the pushback corridor is occupied.'
                      : 'All services complete. Waiting for ramp pushback permission.'
                  : aircraft.phase === 'PUSHBACK'
                    ? aircraft.pushbackStatus === 'DISCONNECTING'
                      ? 'Stopped at the pushback endpoint. Disconnecting the tug.'
                      : 'Reversing along the protected pushback path.'
                    : aircraft.phase === 'RAMP_OUT'
                      ? 'Pushback complete. Stopped at the taxi-ready position, awaiting taxi-out clearance.'
                      : aircraft.phase === 'AT_STAND'
                        ? `Parked at ${aircraft.assignedStandId}. The stand remains occupied.`
                        : definition.arrivalGround &&
                            aircraft.phase === 'RAMP_IN'
                          ? aircraft.waitReason === 'CLEARANCE_REQUIRED'
                            ? 'Stopped at the ramp boundary, waiting for ramp permission.'
                            : `Following the ramp lead-in to ${aircraft.assignedStandId}.`
                          : definition.arrivalGround &&
                              aircraft.phase === 'TAXI_IN'
                            ? aircraft.waitReason === 'NONE'
                              ? 'Taxiing to the ramp boundary under ground control.'
                              : waitLabels[aircraft.waitReason]
                            : aircraft.phase === 'TAXI_IN' && definition.arrival
                              ? 'Stopped clear of the runway. A route to a stand is not yet implemented.'
                              : definition.arrival &&
                                  aircraft.waitReason === 'NONE'
                                ? `${phaseLabel(aircraft.phase)} on the modeled arrival path.`
                                : aircraft.phase === 'GO_AROUND'
                                  ? 'Climbing away because the runway is unavailable.'
                                  : waitLabels[aircraft.waitReason])}
        </p>
      </div>
      {definition.turnaroundPushback && (
        <section className="turnaround-status" aria-label="Turnaround services">
          <h3 className="section-label">
            Turnaround services{' '}
            <span>
              {aircraft.turnaroundTasks?.filter(
                (task) => task.status === 'COMPLETED',
              ).length ?? 0}{' '}
              / {definition.turnaroundPushback.tasks.length}
            </span>
          </h3>
          {aircraft.turnaroundTasks ? (
            <ul className="service-list">
              {aircraft.turnaroundTasks.map((task) => {
                const done = task.status === 'COMPLETED';
                const progress = done
                  ? task.durationTicks
                  : task.status === 'ACTIVE'
                    ? state.tick - task.startedTick!
                    : 0;
                return (
                  <li key={task.id}>
                    <div>
                      <span>{task.label}</span>
                      <small>
                        {done
                          ? 'Done'
                          : task.status === 'ACTIVE'
                            ? `${((task.durationTicks - progress) / 10).toFixed(1)}s left`
                            : 'Waiting'}
                      </small>
                    </div>
                    <progress
                      aria-label={task.label}
                      max={task.durationTicks}
                      value={progress}
                    />
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="panel-note">
              Services begin after parking at DEMO-A1.
            </p>
          )}
          <p className="panel-note">
            Compressed fictional timings. Boarding waits for cabin cleaning,
            fuel servicing, and catering.
          </p>
        </section>
      )}
      {manual && (
        <div className="crossing-action">
          <span className="label">RUNWAY CROSSING REQUEST</span>
          <p>
            {pending
              ? `${pending.status === 'SCHEDULED' ? 'Scheduled for' : 'Queued since'} ${elapsed(pending.requestedTick)} · expires ${elapsed(pending.expiresTick)}. Scope: ${pending.physicalRunwayId} at ${pending.entryNodeId}.`
              : crossingClearance
                ? crossingClearance.status === 'COMPLETED'
                  ? 'Crossing complete.'
                  : 'Runway authority has issued crossing permission.'
                : 'Request permission to cross the runway. The controller still requires taxi clearance and a free runway.'}
          </p>
          <button
            disabled={
              snapshot?.completed ||
              Boolean(pending) ||
              Boolean(crossingClearance) ||
              aircraft.phase !== 'HOLD_SHORT'
            }
            onClick={() => requestCrossing(selected)}
          >
            {pending ? 'Request queued' : 'Request runway crossing'}
          </button>
          {snapshot?.paused && !crossingClearance && (
            <small>Run or step the simulation to process the request.</small>
          )}
        </div>
      )}
      <dl className="inspection-fields">
        {departing && (
          <>
            <div>
              <dt>Departure runway</dt>
              <dd>{aircraft.assignedRunwayDirectionId}</dd>
            </div>
            <div>
              <dt>Runway entry permission</dt>
              <dd>{lineupClearance?.status ?? 'Not issued'}</dd>
            </div>
            <div>
              <dt>Takeoff clearance</dt>
              <dd>{takeoffClearance?.status ?? 'Not issued'}</dd>
            </div>
          </>
        )}
        {definition.arrival && (
          <>
            <div>
              <dt>Landing clearance</dt>
              <dd>{landingClearance?.status ?? 'Not issued'}</dd>
            </div>
            <div>
              <dt>Vertical speed</dt>
              <dd>{aircraft.verticalSpeedMps.toFixed(1)} m/s</dd>
            </div>
          </>
        )}
        {definition.arrivalGround && (
          <>
            <div>
              <dt>Assigned stand</dt>
              <dd>
                {aircraft.assignedStandId ??
                  (aircraft.pushbackStatus === 'COMPLETE'
                    ? 'Vacated'
                    : 'Awaiting reservation')}
              </dd>
            </div>
            <div>
              <dt>Ramp clearance</dt>
              <dd>{rampClearance?.status ?? 'Not issued'}</dd>
            </div>
          </>
        )}
        {definition.turnaroundPushback && (
          <>
            <div>
              <dt>Pushback permission</dt>
              <dd>{pushbackClearance?.status ?? 'Not issued'}</dd>
            </div>
            <div>
              <dt>Tug</dt>
              <dd>
                {aircraft.pushbackStatus === 'COMPLETE'
                  ? 'Disconnected'
                  : aircraft.pushbackStatus === 'DISCONNECTING'
                    ? 'Disconnecting'
                    : aircraft.pushbackStatus === 'ATTACHED'
                      ? 'Connected'
                      : 'Not connected'}
              </dd>
            </div>
          </>
        )}
        {scenario.journeys.find((item) => item.aircraftId === selected)
          ?.crossingId && (
          <div>
            <dt>Crossing clearance</dt>
            <dd
              className={
                crossingClearance?.status === 'ACTIVE' ? 'text-teal' : ''
              }
            >
              {crossingClearance?.status === 'ACTIVE'
                ? 'Active · scoped entry'
                : crossingClearance?.status === 'COMPLETED'
                  ? 'Completed'
                  : 'Not issued'}
            </dd>
          </div>
        )}
        <div>
          <dt>Taxi clearance</dt>
          <dd className={clearance ? 'text-teal' : ''}>
            {clearance
              ? 'Active'
              : definition.arrivalGround
                ? (taxiHistory?.status ?? 'Not issued')
                : definition.arrival
                  ? 'Not applicable'
                  : aircraft.waitReason === 'RUNWAY_SLOT'
                    ? 'Completed'
                    : 'Not issued'}
          </dd>
        </div>
        <div>
          <dt>Resource claim</dt>
          <dd>
            {aircraft.activeReservationIds.length ? 'Resources held' : 'None'}
          </dd>
        </div>
        <div>
          <dt>Route progress</dt>
          <dd>
            {route
              ? aircraft.flightMode === 'AIR' && definition.arrival
                ? 'Exit path pending'
                : `Edge ${Math.min((aircraft.activeRouteCursor ?? 0) + 1, route.edgeIds.length)} of ${route.edgeIds.length}`
              : '—'}
          </dd>
        </div>
        <div>
          <dt>East / North</dt>
          <dd>
            {aircraft.pose.position.eastM.toFixed(1)} /{' '}
            {aircraft.pose.position.northM.toFixed(1)} m
          </dd>
        </div>
        <div>
          <dt>Phase since</dt>
          <dd>{elapsed(aircraft.phaseSinceTick)}</dd>
        </div>
      </dl>
      <div className="route-summary">
        <span className="label">
          {definition.arrival && aircraft.activeRouteId?.startsWith('arrival:')
            ? 'PLANNED RUNWAY EXIT'
            : 'ASSIGNED ROUTE'}
        </span>
        <p>
          {route
            ? `${scenario.edges.find((edge) => edge.id === route.edgeIds[0])?.fromNodeId ?? journey?.fromNodeId} / ${route.destinationNodeId}`
            : departing && aircraft.phase === 'HOLD_SHORT'
              ? `Stopped at ${definition.departureGround!.holdNodeId}`
              : departing && aircraft.phase === 'LINE_UP'
                ? `Lined up on ${aircraft.assignedRunwayDirectionId}`
                : departing &&
                    ['TAKEOFF_ROLL', 'INITIAL_CLIMB', 'EXITED'].includes(
                      aircraft.phase,
                    )
                  ? aircraft.phase === 'EXITED'
                    ? 'Departure complete'
                    : `Departing ${aircraft.assignedRunwayDirectionId}`
                  : aircraft.phase === 'AT_STAND'
                    ? `Parked at ${aircraft.assignedStandId}`
                    : 'Waiting for route'}
        </p>
        <small>
          {route
            ? scenario.edges
                .filter((edge) => route.edgeIds.includes(edge.id))
                .reduce((sum, edge) => sum + edge.lengthM, 0)
                .toFixed(1)
            : '—'}
          m ·{' '}
          {departing
            ? 'outbound route'
            : aircraft.activeRouteId?.startsWith('pushback:')
              ? 'reverse tug path'
              : definition.arrivalGround
                ? aircraft.activeRouteId?.includes(':RAMP:') ||
                  aircraft.phase === 'AT_STAND'
                  ? 'stand lead-in'
                  : 'arrival route'
                : journey?.crossingId
                  ? 'runway crossing'
                  : 'shared intersection'}
        </small>
      </div>
      <p className="panel-note">
        Ground clearance and resource reservations are separate. Both are
        required to start taxiing.
        {journey?.crossingId &&
          ' This route also requires runway authority for its nominated crossing entry.'}
        {definition.arrivalGround &&
          ' Entering the stand lead-in requires separate ramp permission.'}
      </p>
    </>
  );
}

export function ResourcesPanel({ snapshot, select }: DataProps) {
  const config = useMemo(
    () =>
      getDebugScenario(snapshot?.state.scenarioId ?? 'SYNTHETIC-TAXI-01')
        .config,
    [snapshot?.state.scenarioId],
  );
  const records = Object.values(snapshot?.state.reservations ?? {});
  const live = records.filter((item) => item.status === 'ACTIVE');
  const primaryClaim = live.find(
    (item) =>
      item.resourceId ===
      (config.runways?.physicalRunways[0]?.protectedZoneId ??
        'DEMO_INTERSECTION'),
  );
  const standClaim = live.find(
    (item) => item.resourceId === config.arrivalGround?.stand.clearanceZoneId,
  );
  return (
    <>
      <p className="panel-intro">
        {config.departure
          ? 'Taxi lanes remain protected through lineup. Takeoff needs separate runway permission. Runway protection releases only after the full aircraft clears the departure end.'
          : config.departureGround
            ? 'The outbound route is acquired while pushback protection remains held. Ramp claims release only after the full aircraft clears the area. The taxi lane and runway hold remain protected while waiting.'
            : config.turnaroundPushback
              ? 'The stand stays reserved through services and pushback. Once the tug disconnects, the stand is released; the occupied corridor and lanes stay protected pending taxi-out.'
              : config.arrivalGround
                ? 'Runway protection is released before ground handoff. Taxi/ramp lanes are released after parking; the occupied stand remains reserved.'
                : config.arrival
                  ? 'The landing operation protects the whole physical runway through rollout and the complete exit. No stand route is implemented yet.'
                  : config.runways
                    ? 'Both runway directions share one protected resource. RUNWAY-OP is a scripted booking, not an animated flight.'
                    : 'Shared intersection protection and reservation history, updated on every simulation tick.'}
      </p>
      <div className="resource-status">
        <span className="label">
          {config.runways ? 'PHYSICAL RUNWAY PROTECTION' : 'DEMO INTERSECTION'}
        </span>
        <strong>
          {primaryClaim ? `Held by ${primaryClaim.aircraftId}` : 'Available'}
        </strong>
        <p>
          {primaryClaim?.aircraftId === 'RUNWAY-OP'
            ? 'A scripted runway operation holds this strip until 20.0s. It is a resource booking, not an animated flight.'
            : primaryClaim
              ? 'Protection stays held until the full aircraft clears the protected area.'
              : 'No aircraft currently holds this resource.'}
        </p>
      </div>
      {config.arrivalGround && (
        <div className="resource-status">
          <span className="label">STAND {config.arrivalGround.stand.id}</span>
          <strong>
            {standClaim
              ? `${snapshot?.state.aircraft[standClaim.aircraftId]?.flightMode === 'PARKED' ? 'Occupied' : 'Reserved'} by ${standClaim.aircraftId}`
              : 'Available'}
          </strong>
          <p>The stand stays claimed while the parked aircraft occupies it.</p>
        </div>
      )}
      {config.turnaroundPushback && (
        <div className="resource-status">
          <span className="label">PUSHBACK CORRIDOR</span>
          <strong>
            {live.some((item) => item.resourceId === 'PUSHBACK_CORRIDOR_A1')
              ? 'Protected'
              : 'Available'}
          </strong>
          <p>
            Ramp permission and a complete corridor claim are required before
            the tug moves.
          </p>
        </div>
      )}
      {config.departureGround && (
        <div className="resource-status">
          <span className="label">DEPARTURE HOLD</span>
          <strong>
            {live.some((item) => item.resourceId === 'DEPARTURE_HOLD')
              ? 'Protected'
              : 'Available'}
          </strong>
          <p>
            Taxi permission ends outside the runway. Line-up and takeoff require
            separate runway authority.
          </p>
        </div>
      )}
      <h3 className="section-label">
        Reservation history <span>{records.length}</span>
      </h3>
      {records.length ? (
        <div className="reservation-list">
          {records
            .slice()
            .reverse()
            .map((item) => (
              <div className="reservation-card" key={item.id}>
                <div>
                  {Object.hasOwn(
                    snapshot?.state.aircraft ?? {},
                    item.aircraftId,
                  ) ? (
                    <button
                      className="text-button"
                      onClick={() => select(item.aircraftId)}
                    >
                      {item.aircraftId}
                    </button>
                  ) : (
                    <strong>{item.aircraftId}</strong>
                  )}
                  <span
                    className={`reservation-state ${item.status.toLowerCase()}`}
                  >
                    {item.status.toLowerCase()}
                  </span>
                </div>
                <dl>
                  <div>
                    <dt>Resource</dt>
                    <dd>{resourceLabel(item.resourceId, config.runways)}</dd>
                  </div>
                  <div>
                    <dt>Granted</dt>
                    <dd>{elapsed(item.startsTick)}</dd>
                  </div>
                  <div>
                    <dt>Estimated end</dt>
                    <dd>{elapsed(item.endsTick)}</dd>
                  </div>
                  <div>
                    <dt>Release</dt>
                    <dd>
                      {item.releasePolicy === 'EXPLICIT'
                        ? item.aircraftId === 'RUNWAY-OP'
                          ? 'Explicit scripted release'
                          : item.resourceId ===
                              config.arrivalGround?.stand.clearanceZoneId
                            ? 'Retained while stand is occupied'
                            : item.requestId.startsWith('pushback:')
                              ? config.departureGround
                                ? 'After full ramp clearance'
                                : 'Retained pending taxi-out'
                              : item.requestId.startsWith('departure-ground:')
                                ? item.resourceId === 'DEPARTURE_RAMP_LANE'
                                  ? 'After full ramp clearance'
                                  : config.departure
                                    ? 'After lining up clear of taxi lanes'
                                    : 'Retained at runway hold'
                                : item.requestId.startsWith('departure:')
                                  ? 'After full departure-end clearance'
                                  : 'After route completion'
                        : 'Timed booking'}
                    </dd>
                  </div>
                </dl>
              </div>
            ))}
        </div>
      ) : (
        <p className="panel-empty">
          Reservations appear when ground clearance permits a movement request.
        </p>
      )}
    </>
  );
}

export function TimelinePanel({ snapshot, selected }: DataProps) {
  const runways = useMemo(
    () =>
      getDebugScenario(snapshot?.state.scenarioId ?? 'SYNTHETIC-TAXI-01').config
        .runways,
    [snapshot?.state.scenarioId],
  );
  const [filtered, setFiltered] = useState(false);
  const events = (snapshot?.state.events ?? [])
    .filter((event) => !filtered || event.aircraftId === selected)
    .slice()
    .reverse();
  function exportEvents(): void {
    const state = snapshot?.state;
    if (!state) return;
    const blob = new Blob(
      [
        JSON.stringify(
          {
            scenarioId: state.scenarioId,
            airportDatasetId: state.airportDatasetId,
            tickSeconds: 0.1,
            events: state.events,
          },
          null,
          2,
        ),
      ],
      { type: 'application/json' },
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'sea-simulator-events.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <>
      <div className="timeline-tools">
        <span>{events.length} decisions · newest first</span>
        <label>
          <input
            type="checkbox"
            checked={filtered}
            onChange={(event) => setFiltered(event.target.checked)}
          />
          {selected} only
        </label>
        <button
          disabled={!snapshot?.state.events.length}
          onClick={exportEvents}
        >
          Export JSON
        </button>
      </div>
      {events.length ? (
        <div className="event-scroll">
          <table>
            <thead>
              <tr>
                <th>Sim time</th>
                <th>Aircraft</th>
                <th>Decision</th>
                <th>Reason / resource</th>
              </tr>
            </thead>
            <tbody>
              {events.map((event) => (
                <tr key={`${snapshot?.runId}-${event.id}`}>
                  <td className="mono">{elapsed(event.tick)}</td>
                  <td
                    className={
                      event.aircraftId === 'SIM101' ? 'text-teal' : 'text-amber'
                    }
                  >
                    {event.aircraftId ?? 'SYSTEM'}
                  </td>
                  <td>{eventText(event)}</td>
                  <td className="event-reason">
                    {event.reasonCode?.replaceAll('_', ' ').toLowerCase() ??
                      (event.resourceId?.startsWith('surface:route:')
                        ? 'Assigned taxi route'
                        : event.resourceId
                          ? resourceLabel(event.resourceId, runways)
                          : '—')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="panel-empty">
          Run or step the simulation to see clearances, holds, and movement
          decisions.
        </p>
      )}
    </>
  );
}

export interface ViewSettings {
  scenarioId: string;
  loadScenario: (scenarioId: DebugScenarioId) => void;
  cameraMode: CameraMode;
  setCameraMode: (mode: CameraMode) => void;
  showRoutes: boolean;
  setShowRoutes: (value: boolean) => void;
  showReservations: boolean;
  setShowReservations: (value: boolean) => void;
  showNodes: boolean;
  setShowNodes: (value: boolean) => void;
}
export function ViewPanel(props: ViewSettings & { selected: string }) {
  return (
    <>
      <p className="panel-intro">
        Choose a camera and the information drawn over the simulation.
      </p>
      <h3 className="section-label">Scenario</h3>
      <label className="scenario-picker">
        <span className="select-wrap">
          <select
            aria-label="Simulation scenario"
            value={props.scenarioId}
            onChange={(event) => {
              const id = event.target.value;
              if (
                id === 'SYNTHETIC-TAXI-01' ||
                id === 'SYNTHETIC-CURVED-TAXI-01' ||
                id === 'SYNTHETIC-RUNWAY-CROSSING-01' ||
                id === 'SYNTHETIC-MANUAL-CROSSING-01' ||
                id === 'SYNTHETIC-ARRIVAL-01' ||
                id === 'SYNTHETIC-ARRIVAL-STAND-01' ||
                id === 'SYNTHETIC-TURNAROUND-01' ||
                id === 'SYNTHETIC-TAXI-OUT-01' ||
                id === 'SYNTHETIC-DEPARTURE-01'
              )
                props.loadScenario(id);
            }}
          >
            {debugScenarioOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.title}
              </option>
            ))}
          </select>
          <svg viewBox="0 0 12 12" aria-hidden="true">
            <path d="m3 4 3 3 3-3" />
          </svg>
        </span>
      </label>
      <p className="scenario-hint">
        Changing scenario resets and pauses the run. All layouts use fictional
        geometry.
      </p>
      <h3 className="section-label">Camera</h3>
      <div className="camera-options" role="group" aria-label="Camera view">
        {(['perspective', 'top', 'follow'] as const).map((mode) => (
          <button
            key={mode}
            aria-pressed={props.cameraMode === mode}
            onClick={() => props.setCameraMode(mode)}
          >
            {mode === 'top'
              ? 'Top-down'
              : mode === 'follow'
                ? `Follow ${props.selected}`
                : 'Perspective / orbit'}
          </button>
        ))}
      </div>
      <h3 className="section-label">Scene overlays</h3>
      <div className="overlay-options">
        <label>
          <input
            type="checkbox"
            checked={props.showRoutes}
            onChange={(event) => props.setShowRoutes(event.target.checked)}
          />
          Taxi routes
        </label>
        <label>
          <input
            type="checkbox"
            checked={props.showReservations}
            onChange={(event) =>
              props.setShowReservations(event.target.checked)
            }
          />
          Resource reservations
        </label>
        <label>
          <input
            type="checkbox"
            checked={props.showNodes}
            onChange={(event) => props.setShowNodes(event.target.checked)}
          />
          Graph nodes
        </label>
      </div>
      <p className="panel-note">
        Drag to orbit and scroll to zoom. In follow mode, the camera tracks the
        selected aircraft while keeping your chosen angle and zoom.
      </p>
    </>
  );
}
