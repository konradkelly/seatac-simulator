import { useState } from 'react';
import type { ReactNode } from 'react';
import type {
  AircraftInstance,
  Clearance,
  ClearanceAction,
  ConflictZone,
  Reservation,
} from '../../../src/contracts.js';
import type { DebugSnapshot } from '../../../packages/shared/src/simulation-protocol.js';
import type { EngineConfiguration } from '../../../packages/simulation/src/engine.js';
import { getFlights } from '../../../packages/simulation/src/flights.js';
import type { FlightConfiguration } from '../../../packages/simulation/src/flights.js';
import { mpsToKnots } from '../../../packages/shared/src/units.js';
import { Icon } from './Icon.js';
import {
  colorOf,
  elapsed,
  eventText,
  flightProgress,
  inboundText,
  isHolding,
  neutralColor,
  phaseLabel,
  resourceLabel,
  shortStatus,
  statusText,
} from './presentation.js';
import type { RosterEntry } from './presentation.js';

interface DataProps {
  snapshot: DebugSnapshot | null;
  config: EngineConfiguration;
  roster: readonly RosterEntry[];
  selected: string;
  select: (id: string) => void;
}

function Progress({
  flight,
  aircraft,
  color,
  labelled = false,
}: {
  flight: FlightConfiguration;
  aircraft: AircraftInstance | undefined;
  color: string;
  labelled?: boolean;
}) {
  const { labels, current } = flightProgress(flight, aircraft?.phase);
  return (
    <ol
      className={`flight-progress ${labelled ? 'labelled' : ''}`}
      aria-label="Flight progress"
    >
      {labels.map((label, index) => (
        <li
          key={label}
          className={
            index < current ? 'done' : index === current ? 'current' : ''
          }
          aria-current={index === current ? 'step' : undefined}
        >
          <i style={index <= current ? { background: color } : undefined} />
          <span className={labelled ? '' : 'visually-hidden'}>{label}</span>
        </li>
      ))}
    </ol>
  );
}

export function TrafficPanel({
  snapshot,
  config,
  roster,
  selected,
  select,
}: DataProps) {
  const state = snapshot?.state;
  const present = Object.values(state?.aircraft ?? {}).filter(
    (item) => item.phase !== 'EXITED',
  );
  const counts: [string, number][] = [
    ['Airborne', present.filter((item) => item.flightMode === 'AIR').length],
    ['On ground', present.filter((item) => item.flightMode !== 'AIR').length],
    ['Waiting', present.filter(isHolding).length],
  ];
  const flights = getFlights(config);
  return (
    <>
      <div className="traffic-summary">
        {counts.map(([label, count]) => (
          <div key={label}>
            <strong>{count}</strong>
            <span>{label}</span>
          </div>
        ))}
      </div>
      <div className="aircraft-list" aria-label="Select aircraft">
        {roster.map((entry) => {
          const aircraft = state?.aircraft[entry.id];
          const flight = flights.find(
            (item) => item.arrival.aircraftId === entry.id,
          );
          const airborne = aircraft?.flightMode === 'AIR';
          return (
            <button
              key={entry.id}
              className={`aircraft-row ${entry.id === selected ? 'selected' : ''} ${!aircraft || aircraft.phase === 'EXITED' ? 'inactive' : ''}`}
              style={{ borderLeftColor: entry.color }}
              onClick={() => select(entry.id)}
              aria-label={`Inspect ${entry.callsign}`}
            >
              <span className="row-main">
                <strong>{entry.callsign}</strong>
                <small
                  className={aircraft && isHolding(aircraft) ? 'holding' : ''}
                >
                  {aircraft
                    ? shortStatus(aircraft)
                    : inboundText(entry, state?.tick ?? 0)}
                </small>
              </span>
              {aircraft && aircraft.phase !== 'EXITED' && (
                <span className="row-speed">
                  {mpsToKnots(aircraft.groundSpeedMps).toFixed(0)} kt
                  <small>
                    {airborne
                      ? `${aircraft.pose.position.upM.toFixed(0)} m`
                      : (aircraft.assignedStandId ?? 'Ground')}
                  </small>
                </span>
              )}
              {flight && (
                <Progress
                  flight={flight}
                  aircraft={aircraft}
                  color={entry.color}
                />
              )}
            </button>
          );
        })}
      </div>
      <p className="panel-note">
        Fictional flights, not live traffic. Select one to see its permissions,
        route, and services.
      </p>
    </>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const permissionLabels: [ClearanceAction, string][] = [
  ['LAND', 'Landing'],
  ['TAXI', 'Taxi'],
  ['RUNWAY_CROSS', 'Runway crossing'],
  ['RAMP_MOVE', 'Ramp movement'],
  ['PUSHBACK', 'Pushback'],
  ['LINE_UP', 'Line up'],
  ['TAKEOFF', 'Takeoff'],
];
const permissionStatus: Record<Clearance['status'], string> = {
  ACTIVE: 'Active',
  COMPLETED: 'Completed',
  REVOKED: 'Revoked',
  EXPIRED: 'Expired',
};
/** Permissions this aircraft can ever need in the current scenario. */
function expectedPermissions(
  flight: FlightConfiguration | undefined,
  crossing: boolean,
): Set<ClearanceAction> {
  if (!flight) return new Set(crossing ? ['TAXI', 'RUNWAY_CROSS'] : ['TAXI']);
  return new Set<ClearanceAction>([
    'LAND',
    ...(flight.arrivalGround ? (['TAXI', 'RAMP_MOVE'] as const) : []),
    ...(flight.turnaroundPushback ? (['PUSHBACK'] as const) : []),
    ...(flight.departure ? (['LINE_UP', 'TAKEOFF'] as const) : []),
  ]);
}

export function AircraftPanel({
  snapshot,
  config,
  roster,
  selected,
  requestCrossing,
  following,
  toggleFollow,
}: DataProps & {
  requestCrossing: (id: string) => void;
  following: boolean;
  toggleFollow: () => void;
}) {
  const state = snapshot?.state;
  const surface = config.surface!;
  const entry = roster.find((item) => item.id === selected);
  const aircraft = state?.aircraft[selected];
  const flight = getFlights(config).find(
    (item) => item.arrival.aircraftId === selected,
  );
  if (!state || !entry)
    return <p className="panel-intro">Connecting to aircraft data…</p>;
  if (!aircraft)
    return (
      <>
        <div className="detail-title">
          <strong style={{ color: entry.color }}>{entry.callsign}</strong>
          <span className="phase-badge">Inbound</span>
        </div>
        {flight && (
          <Progress
            flight={flight}
            aircraft={undefined}
            color={entry.color}
            labelled
          />
        )}
        <div className="constraint-box">
          <span className="label">NOT YET ON THE MAP</span>
          <p>
            {inboundText(entry, state.tick)}. The aircraft appears at the
            approach fix once that airspace is free.
          </p>
        </div>
      </>
    );

  const type = surface.aircraftTypes.find(
    (item) => item.typeId === aircraft.aircraftTypeId,
  );
  const route = state.routes[aircraft.activeRouteId ?? ''];
  const journey = surface.journeys.find((item) => item.aircraftId === selected);
  const clearances = Object.values(state.clearances).filter(
    (item) => item.aircraftId === selected,
  );
  const permissions = expectedPermissions(flight, Boolean(journey?.crossingId));
  const held = aircraft.activeReservationIds.flatMap(
    (id) => state.reservations[id] ?? [],
  );
  const airborne = aircraft.flightMode === 'AIR';
  return (
    <>
      <div className="detail-title">
        <strong style={{ color: entry.color }}>{aircraft.callsign}</strong>
        <span className={`phase-badge ${isHolding(aircraft) ? 'holding' : ''}`}>
          {shortStatus(aircraft)}
        </span>
      </div>
      {flight && (
        <Progress
          flight={flight}
          aircraft={aircraft}
          color={entry.color}
          labelled
        />
      )}
      <div className={`constraint-box ${isHolding(aircraft) ? 'holding' : ''}`}>
        <span className="label">
          {isHolding(aircraft) ? 'WAITING' : 'CURRENT ACTION'}
        </span>
        <p>{statusText(aircraft, flight)}</p>
      </div>
      <div className="metric-grid">
        <div>
          <span className="label">SPEED</span>
          <strong>
            {mpsToKnots(aircraft.groundSpeedMps).toFixed(0)} <small>kt</small>
          </strong>
        </div>
        <div>
          <span className="label">ALTITUDE</span>
          <strong>
            {aircraft.pose.position.upM.toFixed(0)} <small>m</small>
          </strong>
        </div>
        <div>
          <span className="label">STAND</span>
          <strong>{aircraft.assignedStandId ?? '—'}</strong>
        </div>
      </div>
      <button
        className="wide-button"
        aria-pressed={following}
        onClick={toggleFollow}
        disabled={aircraft.phase === 'EXITED'}
      >
        <Icon name="view" />
        {following ? 'Stop following' : 'Follow with camera'}
      </button>
      {config.scenarioId === 'SYNTHETIC-MANUAL-CROSSING-01' && (
        <CrossingRequest
          snapshot={snapshot}
          aircraft={aircraft}
          requestCrossing={requestCrossing}
        />
      )}
      {aircraft.turnaroundTasks && (
        <Services aircraft={aircraft} tick={state.tick} />
      )}
      <h3 className="section-label">Permissions</h3>
      <dl className="inspection-fields">
        {permissionLabels
          .filter(([action]) => permissions.has(action))
          .map(([action, label]) => {
            // Taxi and ramp permission are issued again for the outbound route.
            const status = clearances
              .filter((item) => item.action === action)
              .at(-1)?.status;
            return (
              <Field key={action} label={label}>
                <span className={status === 'ACTIVE' ? 'text-teal' : ''}>
                  {status ? permissionStatus[status] : 'Not issued'}
                </span>
              </Field>
            );
          })}
      </dl>
      <h3 className="section-label">
        Reserved resources <span>{held.length}</span>
      </h3>
      {held.length ? (
        <ul className="chip-list">
          {held.map((item) => (
            <li key={item.id}>
              {resourceLabel(item.resourceId, config.runways)}
            </li>
          ))}
        </ul>
      ) : (
        <p className="quiet">None held.</p>
      )}
      <details className="technical">
        <summary>Technical details</summary>
        <dl className="inspection-fields">
          <Field label="Phase">
            {phaseLabel(aircraft.phase)} since{' '}
            {elapsed(aircraft.phaseSinceTick)}
          </Field>
          {aircraft.assignedRunwayDirectionId && (
            <Field label="Assigned runway">
              {aircraft.assignedRunwayDirectionId}
            </Field>
          )}
          <Field label="Route">
            {!route
              ? '—'
              : airborne
                ? 'Runway exit planned'
                : `Edge ${Math.min((aircraft.activeRouteCursor ?? 0) + 1, route.edgeIds.length)} of ${route.edgeIds.length}, to ${route.destinationNodeId}`}
          </Field>
          <Field label="Vertical speed">
            {aircraft.verticalSpeedMps.toFixed(1)} m/s
          </Field>
          <Field label="East / North">
            {aircraft.pose.position.eastM.toFixed(1)} /{' '}
            {aircraft.pose.position.northM.toFixed(1)} m
          </Field>
          <Field label="Size">
            {type?.lengthM} m long, {type?.wingspanM} m span
          </Field>
        </dl>
      </details>
      <p className="panel-note">
        Permission and reserved resources are separate. An aircraft needs both
        before it moves.
      </p>
    </>
  );
}

function CrossingRequest({
  snapshot,
  aircraft,
  requestCrossing,
}: {
  snapshot: DebugSnapshot;
  aircraft: AircraftInstance;
  requestCrossing: (id: string) => void;
}) {
  const pending = snapshot.crossingRequests.find(
    (request) => request.aircraftId === aircraft.id,
  );
  const clearance = Object.values(snapshot.state.clearances).find(
    (item) => item.aircraftId === aircraft.id && item.action === 'RUNWAY_CROSS',
  );
  return (
    <div className="crossing-action">
      <span className="label">RUNWAY CROSSING REQUEST</span>
      <p>
        {pending
          ? `${pending.status === 'SCHEDULED' ? 'Scheduled for' : 'Queued since'} ${elapsed(pending.requestedTick)} · expires ${elapsed(pending.expiresTick)}. Scope: ${pending.physicalRunwayId} at ${pending.entryNodeId}.`
          : clearance
            ? clearance.status === 'COMPLETED'
              ? 'Crossing complete.'
              : 'Runway authority has issued crossing permission.'
            : 'Request permission to cross the runway. The controller still requires taxi clearance and a free runway.'}
      </p>
      <button
        disabled={
          snapshot.completed ||
          Boolean(pending) ||
          Boolean(clearance) ||
          aircraft.phase !== 'HOLD_SHORT'
        }
        onClick={() => requestCrossing(aircraft.id)}
      >
        {pending ? 'Request queued' : 'Request runway crossing'}
      </button>
      {snapshot.paused && !clearance && (
        <small>Run or step the simulation to process the request.</small>
      )}
    </div>
  );
}

function Services({
  aircraft,
  tick,
}: {
  aircraft: AircraftInstance;
  tick: number;
}) {
  const tasks = aircraft.turnaroundTasks ?? [];
  const done = tasks.filter((task) => task.status === 'COMPLETED').length;
  return (
    <details
      className="technical"
      open={done < tasks.length}
      aria-label="Turnaround services"
    >
      <summary>
        Turnaround services{' '}
        <span>
          {done} / {tasks.length}
        </span>
      </summary>
      <ul className="service-list">
        {tasks.map((task) => {
          const progress =
            task.status === 'COMPLETED'
              ? task.durationTicks
              : task.status === 'ACTIVE'
                ? tick - task.startedTick!
                : 0;
          return (
            <li key={task.id}>
              <div>
                <span>{task.label}</span>
                <small>
                  {task.status === 'COMPLETED'
                    ? 'Done'
                    : task.status === 'ACTIVE'
                      ? `${((task.durationTicks - progress) / 10).toFixed(0)}s left`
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
    </details>
  );
}

const boardGroups: { title: string; kinds: ConflictZone['kind'][] }[] = [
  {
    title: 'Runway and approach',
    kinds: [
      'APPROACH_FIX',
      'RUNWAY_PROTECTED',
      'RUNWAY_CROSSING',
      'RUNWAY_EXIT_HOLD',
    ],
  },
  { title: 'Stands', kinds: ['STAND_CLEARANCE'] },
  {
    title: 'Taxi and ramp',
    kinds: ['TAXI_INTERSECTION', 'TAXILANE', 'PUSHBACK_CORRIDOR'],
  },
];
const historyLimit = 40;

export function ResourcesPanel({
  snapshot,
  config,
  roster,
  select,
}: DataProps) {
  const records = Object.values(snapshot?.state.reservations ?? {});
  const live = records.filter((item) => item.status === 'ACTIVE');
  const holder = (id: string) => {
    const known = roster.some((item) => item.id === id);
    return known ? (
      <button
        className="holder"
        style={{ color: colorOf(roster, id) }}
        onClick={() => select(id)}
      >
        {id}
      </button>
    ) : (
      <span className="holder" style={{ color: neutralColor }}>
        {id}
      </span>
    );
  };
  return (
    <>
      <p className="panel-intro">
        Each of these can be held by one operation at a time. Everyone else
        waits until it is released.
      </p>
      {boardGroups.map((group) => {
        const zones = group.kinds.flatMap((kind) =>
          (config.conflictZones ?? []).filter((zone) => zone.kind === kind),
        );
        if (!zones.length) return null;
        return (
          <section key={group.title}>
            <h3 className="section-label">{group.title}</h3>
            <ul className="resource-board">
              {zones.map((zone) => {
                const claim = live.find((item) => item.resourceId === zone.id);
                return (
                  <li key={zone.id} className={claim ? 'held' : ''}>
                    <span>{resourceLabel(zone.id, config.runways)}</span>
                    {claim ? (
                      holder(claim.aircraftId)
                    ) : (
                      <span className="free">Free</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {records.some(
        (item) => !roster.some((r) => r.id === item.aircraftId),
      ) && (
        <p className="panel-note">
          Names shown in grey are scripted bookings, not aircraft on the map.
        </p>
      )}
      <details className="technical">
        <summary>
          Reservation history <span>{records.length}</span>
        </summary>
        {records.length ? (
          <ul className="history-list">
            {records
              .slice(-historyLimit)
              .reverse()
              .map((item) => (
                <li key={item.id}>
                  <div>
                    {holder(item.aircraftId)}
                    <small>{phaseLabelOf(item)}</small>
                  </div>
                  <p>{resourceLabel(item.resourceId, config.runways)}</p>
                </li>
              ))}
          </ul>
        ) : (
          <p className="quiet">Nothing reserved yet.</p>
        )}
        {records.length > historyLimit && (
          <p className="quiet">Showing the latest {historyLimit}.</p>
        )}
      </details>
    </>
  );
}
function phaseLabelOf(item: Reservation): string {
  const from = elapsed(item.startsTick);
  return item.status === 'ACTIVE'
    ? `Held since ${from}`
    : `${item.status === 'SCHEDULED' ? 'Scheduled for' : 'Released, held from'} ${from}`;
}

const eventLimit = 200;
export function TimelinePanel({ snapshot, config, roster, select }: DataProps) {
  const [aircraftId, setAircraftId] = useState('');
  const [showBookings, setShowBookings] = useState(false);
  const all = snapshot?.state.events ?? [];
  const events = all.filter(
    (event) =>
      (!aircraftId || event.aircraftId === aircraftId) &&
      (showBookings || !event.type.startsWith('RESERVATION_')),
  );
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
        <div className="segmented" role="group" aria-label="Filter by aircraft">
          {[{ id: '', callsign: 'All' }, ...roster].map((item) => (
            <button
              key={item.id}
              aria-pressed={aircraftId === item.id}
              onClick={() => setAircraftId(item.id)}
            >
              {item.callsign}
            </button>
          ))}
        </div>
        <label>
          <input
            type="checkbox"
            checked={showBookings}
            onChange={(event) => setShowBookings(event.target.checked)}
          />
          Show resource bookings
        </label>
        <span>
          {events.length > eventLimit
            ? `Latest ${eventLimit} of ${events.length}`
            : `${events.length} events`}{' '}
          · newest first
        </span>
        <button
          disabled={!all.length}
          onClick={exportEvents}
          title="Exports every event, ignoring these filters"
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
                <th>Event</th>
                <th>Reason / resource</th>
              </tr>
            </thead>
            <tbody>
              {events
                .slice(-eventLimit)
                .reverse()
                .map((event) => (
                  <tr key={`${snapshot?.runId}-${event.id}`}>
                    <td className="mono">{elapsed(event.tick)}</td>
                    <td>
                      {roster.some((item) => item.id === event.aircraftId) ? (
                        <button
                          className="holder"
                          style={{ color: colorOf(roster, event.aircraftId) }}
                          onClick={() => select(event.aircraftId!)}
                        >
                          {event.aircraftId}
                        </button>
                      ) : (
                        <span style={{ color: neutralColor }}>
                          {event.aircraftId ?? 'SYSTEM'}
                        </span>
                      )}
                    </td>
                    <td>{eventText(event)}</td>
                    <td
                      className={`event-reason ${event.reasonCode || event.resourceId ? '' : 'none'}`}
                    >
                      {event.reasonCode?.replaceAll('_', ' ').toLowerCase() ??
                        (event.resourceId?.includes(':')
                          ? 'Assigned route'
                          : event.resourceId
                            ? resourceLabel(event.resourceId, config.runways)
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
  showRoutes: boolean;
  setShowRoutes: (value: boolean) => void;
  showReservations: boolean;
  setShowReservations: (value: boolean) => void;
  showNodes: boolean;
  setShowNodes: (value: boolean) => void;
}
const shortcuts: [string, string][] = [
  ['Space', 'Run or pause'],
  ['F', 'Follow the selected aircraft'],
  ['Esc', 'Close the open panel'],
  ['Drag / scroll', 'Orbit / zoom'],
];
export function ViewPanel(props: ViewSettings) {
  const overlays: [string, boolean, (value: boolean) => void][] = [
    [
      'Taxi, approach, and holding routes',
      props.showRoutes,
      props.setShowRoutes,
    ],
    [
      'Reserved runway and pushback areas',
      props.showReservations,
      props.setShowReservations,
    ],
    ['Route graph nodes', props.showNodes, props.setShowNodes],
  ];
  return (
    <>
      <h3 className="section-label first">Map overlays</h3>
      <div className="overlay-options">
        {overlays.map(([label, checked, change]) => (
          <label key={label}>
            <input
              type="checkbox"
              checked={checked}
              onChange={(event) => change(event.target.checked)}
            />
            {label}
          </label>
        ))}
      </div>
      <h3 className="section-label">Shortcuts</h3>
      <dl className="inspection-fields">
        {shortcuts.map(([keys, action]) => (
          <Field key={keys} label={action}>
            <kbd>{keys}</kbd>
          </Field>
        ))}
      </dl>
    </>
  );
}
