import { useState } from 'react';
import type { DebugSnapshot } from '../../../packages/shared/src/simulation-protocol.js';
import { createSyntheticSurfaceConfig } from '../../../packages/simulation/src/synthetic-surface.js';
import type { CameraMode } from './Scene.js';
import { Icon } from './Icon.js';
import { elapsed, eventText, waitLabels } from './presentation.js';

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
            {aircraft.filter((item) => item.phase === 'TAXI_OUT').length}
          </strong>
          <span>Taxiing</span>
        </div>
        <div>
          <strong>
            {aircraft.filter((item) => item.phase === 'HOLD_SHORT').length}
          </strong>
          <span>Holding</span>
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
              <small>
                {item.phase === 'TAXI_OUT' ? 'Taxiing out' : 'Holding short'}
              </small>
            </span>
            <span className="row-speed">
              {item.groundSpeedMps.toFixed(1)}
              <small>m/s</small>
            </span>
          </button>
        ))}
      </div>
      <p className="panel-note">
        Updates come from the simulation clock. These are fictional flights, not
        live airport traffic.
      </p>
    </>
  );
}

export function AircraftPanel({ snapshot, selected }: DataProps) {
  const state = snapshot?.state;
  const aircraft = state?.aircraft[selected];
  if (!aircraft || !state)
    return <p className="panel-intro">Connecting to aircraft data…</p>;
  const route = aircraft.activeRouteId
    ? state.routes[aircraft.activeRouteId]
    : undefined;
  const clearance = state.clearances[aircraft.activeClearanceIds[0] ?? ''];
  const journey = createSyntheticSurfaceConfig().surface!.journeys.find(
    (item) => item.aircraftId === selected,
  );
  return (
    <>
      <div className="detail-title">
        <strong className={selected === 'SIM101' ? 'text-teal' : 'text-amber'}>
          {aircraft.callsign}
        </strong>
        <span className="phase-badge">
          {aircraft.phase === 'TAXI_OUT' ? 'Taxiing' : 'Holding'}
        </span>
      </div>
      <p className="aircraft-type">
        Synthetic test aircraft · 24m length / 20m span
      </p>
      <div className="metric-grid">
        <div>
          <span className="label">GROUND SPEED</span>
          <strong>
            {aircraft.groundSpeedMps.toFixed(1)} <small>m/s</small>
          </strong>
        </div>
        <div>
          <span className="label">ALTITUDE · ENU</span>
          <strong>
            {aircraft.pose.position.upM.toFixed(0)} <small>m</small>
          </strong>
        </div>
      </div>
      <div className="constraint-box">
        <span className="label">
          {aircraft.phase === 'TAXI_OUT'
            ? 'CURRENT ACTION'
            : 'REASON FOR HOLDING'}
        </span>
        <p>
          {aircraft.phase === 'HOLD_SHORT' && aircraft.waitReason === 'NONE'
            ? 'Waiting to evaluate taxi permission at the next tick.'
            : waitLabels[aircraft.waitReason]}
        </p>
      </div>
      <dl className="inspection-fields">
        <div>
          <dt>Taxi clearance</dt>
          <dd className={clearance ? 'text-teal' : ''}>
            {clearance
              ? 'Active'
              : aircraft.waitReason === 'RUNWAY_SLOT'
                ? 'Completed'
                : 'Not issued'}
          </dd>
        </div>
        <div>
          <dt>Resource claim</dt>
          <dd>
            {aircraft.activeReservationIds.length
              ? 'Intersection held'
              : 'None'}
          </dd>
        </div>
        <div>
          <dt>Route progress</dt>
          <dd>
            {route
              ? `Edge ${Math.min((aircraft.activeRouteCursor ?? 0) + 1, route.edgeIds.length)} of ${route.edgeIds.length}`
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
        <span className="label">ASSIGNED ROUTE</span>
        <p>
          {route
            ? `${journey?.fromNodeId} / ${route.destinationNodeId}`
            : 'Waiting for route'}
        </p>
        <small>160m · shared intersection · destination hold</small>
      </div>
      <p className="panel-note">
        Ground clearance and resource reservations are separate. Both are
        required to start taxiing.
      </p>
    </>
  );
}

export function ResourcesPanel({ snapshot, select }: DataProps) {
  const records = Object.values(snapshot?.state.reservations ?? {});
  const live = records.filter((item) => item.status === 'ACTIVE');
  return (
    <>
      <p className="panel-intro">
        Shared intersection protection and reservation history, updated on every
        simulation tick.
      </p>
      <div className="resource-status">
        <span className="label">DEMO INTERSECTION</span>
        <strong>
          {live[0] ? `Held by ${live[0].aircraftId}` : 'Available'}
        </strong>
        <p>
          {live.length
            ? 'The route stays protected until the aircraft stops clear at its destination.'
            : 'No aircraft currently holds this resource.'}
        </p>
      </div>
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
                  <button
                    className="text-button"
                    onClick={() => select(item.aircraftId)}
                  >
                    {item.aircraftId}
                  </button>
                  <span
                    className={`reservation-state ${item.status.toLowerCase()}`}
                  >
                    {item.status.toLowerCase()}
                  </span>
                </div>
                <dl>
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
                        ? 'After route completion'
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
                      (event.resourceId === 'DEMO_INTERSECTION'
                        ? 'Shared intersection'
                        : event.resourceId?.startsWith('surface:route:')
                          ? 'Assigned taxi route'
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
        selected aircraft.
      </p>
    </>
  );
}
