import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { getDebugScenario } from '../../../packages/simulation/src/debug-scenarios.js';
import type { CameraMode } from './Scene.js';
import { useSimulation } from './useSimulation.js';
import { Icon } from './Icon.js';
import type { IconName } from './Icon.js';
import {
  AircraftPanel,
  ResourcesPanel,
  TimelinePanel,
  TrafficPanel,
  ViewPanel,
} from './Panels.js';
import { elapsed } from './presentation.js';

const Scene = lazy(() => import('./Scene.js'));
type Panel = 'traffic' | 'aircraft' | 'resources' | 'timeline' | 'view';
const tools: { id: Panel; label: string; icon: IconName }[] = [
  { id: 'traffic', label: 'Traffic', icon: 'traffic' },
  { id: 'aircraft', label: 'Aircraft', icon: 'aircraft' },
  { id: 'resources', label: 'Resources', icon: 'resources' },
  { id: 'timeline', label: 'Timeline', icon: 'timeline' },
  { id: 'view', label: 'View', icon: 'view' },
];

export function App() {
  const { snapshot, send, error, ready } = useSimulation();
  const [selected, setSelected] = useState('SIM101');
  const [cameraMode, setCameraMode] = useState<CameraMode>('perspective');
  const [showRoutes, setShowRoutes] = useState(true);
  const [showReservations, setShowReservations] = useState(true);
  const [showNodes, setShowNodes] = useState(false);
  const [activePanel, setActivePanel] = useState<Panel | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenAvailable, setFullscreenAvailable] = useState(false);
  const [displayError, setDisplayError] = useState<string | null>(null);
  const shell = useRef<HTMLDivElement>(null);
  const panelHeading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const previousPanel = useRef<Panel | null>(null);
  const state = snapshot?.state;
  const scenario = useMemo(
    () => getDebugScenario(state?.scenarioId ?? 'SYNTHETIC-TAXI-01'),
    [state?.scenarioId],
  );
  const aircraft = Object.values(state?.aircraft ?? {});
  useEffect(() => {
    if (state && !Object.hasOwn(state.aircraft, selected) && aircraft[0])
      setSelected(aircraft[0].id);
  }, [state?.scenarioId, selected]);
  const reservation = Object.values(state?.reservations ?? {}).find(
    (item) =>
      item.status === 'ACTIVE' &&
      item.resourceId ===
        (scenario.config.runways?.physicalRunways[0]?.protectedZoneId ??
          'DEMO_INTERSECTION'),
  );
  const status = !ready
    ? 'Connecting'
    : snapshot?.completed
      ? 'Complete'
      : snapshot?.paused
        ? 'Paused'
        : 'Running';

  function openPanel(panel: Panel): void {
    trigger.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setActivePanel((current) => (current === panel ? null : panel));
  }
  function inspect(id: string): void {
    setSelected(id);
    if (activePanel !== 'aircraft') openPanel('aircraft');
  }
  useEffect(() => {
    if (activePanel) panelHeading.current?.focus();
    else if (previousPanel.current) {
      if (trigger.current?.isConnected) trigger.current.focus();
      else
        document
          .getElementById(`panel-toggle-${previousPanel.current}`)
          ?.focus();
    }
    previousPanel.current = activePanel;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setActivePanel(null);
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [activePanel]);
  useEffect(() => {
    const sync = () => {
      setFullscreen(document.fullscreenElement === shell.current);
      setFullscreenAvailable(Boolean(document.fullscreenEnabled));
    };
    sync();
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);
  async function toggleFullscreen(): Promise<void> {
    setDisplayError(null);
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await shell.current?.requestFullscreen();
    } catch {
      setDisplayError(
        'Fullscreen is unavailable in this browser. The simulation still fills the window.',
      );
    }
  }
  const data = { snapshot, selected, select: inspect };
  const title = tools.find((tool) => tool.id === activePanel)?.label;

  return (
    <div className="simulation-shell" ref={shell}>
      <main className="scene-stage" aria-label="Synthetic airport simulation">
        {snapshot ? (
          <Suspense
            fallback={<div className="scene-fallback">Preparing 3D view…</div>}
          >
            <Scene
              snapshot={snapshot}
              selected={selected}
              select={inspect}
              cameraMode={cameraMode}
              showRoutes={showRoutes}
              showReservations={showReservations}
              showNodes={showNodes}
            />
          </Suspense>
        ) : (
          <div className="scene-fallback">Connecting to simulation worker…</div>
        )}
      </main>

      <header className="top-hud glass">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
          <div>
            <h1>
              SEA <span>Simulator</span>
            </h1>
            <p>{scenario.title}</p>
          </div>
        </div>
        <div className="top-stats">
          <span>
            <strong>{aircraft.length}</strong> aircraft
          </span>
          <span>
            <strong>
              {
                aircraft.filter(
                  (item) => item.groundSpeedMps > 0 && item.phase !== 'EXITED',
                ).length
              }
            </strong>{' '}
            moving
          </span>
          <span className="synthetic-badge">Simulation only</span>
        </div>
        <div className={`run-state ${status.toLowerCase()}`}>
          <span />
          {status}
        </div>
        <button
          className="icon-button fullscreen-button"
          onClick={toggleFullscreen}
          disabled={!fullscreenAvailable}
          aria-label={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
          title={
            fullscreenAvailable
              ? fullscreen
                ? 'Exit fullscreen'
                : 'Enter fullscreen'
              : 'Browser fullscreen unavailable'
          }
        >
          <Icon name="fullscreen" />
        </button>
      </header>

      <nav className="tool-dock glass" aria-label="Simulation panels">
        {tools.map((tool) => (
          <button
            key={tool.id}
            id={`panel-toggle-${tool.id}`}
            className="tool-button"
            aria-label={`${tool.label} panel`}
            title={tool.label}
            aria-expanded={activePanel === tool.id}
            aria-controls={activePanel === tool.id ? 'data-panel' : undefined}
            onClick={() => openPanel(tool.id)}
          >
            <Icon name={tool.icon} />
            <span>{tool.label}</span>
            {tool.id === 'traffic' && aircraft.length > 0 && (
              <small className="tool-count">{aircraft.length}</small>
            )}
          </button>
        ))}
      </nav>

      <div
        className={`scene-status glass ${activePanel && activePanel !== 'timeline' ? 'panel-visible' : ''}`}
      >
        <span
          className={`legend-swatch ${reservation?.aircraftId === 'SIM101' ? 'teal' : reservation ? 'amber' : 'neutral'}`}
        />
        <span>
          {reservation
            ? `${scenario.config.runways ? 'Runway' : 'Intersection'} held by ${reservation.aircraftId}`
            : `${scenario.config.runways ? 'Runway' : 'Intersection'} available`}
        </span>
      </div>

      {activePanel && (
        <section
          id="data-panel"
          className={`floating-panel glass ${activePanel === 'timeline' ? 'timeline-panel' : 'side-panel'}`}
          aria-labelledby="panel-title"
        >
          <header className="panel-heading">
            <div>
              <span className="eyebrow">LIVE SIMULATION DATA</span>
              <h2 id="panel-title" ref={panelHeading} tabIndex={-1}>
                {title}
                {activePanel === 'aircraft' && <small> / {selected}</small>}
              </h2>
            </div>
            <button
              className="icon-button"
              onClick={() => setActivePanel(null)}
              aria-label={`Close ${title} panel`}
              title="Close panel (Esc)"
            >
              <Icon name="close" />
            </button>
          </header>
          <div className="panel-content">
            {activePanel === 'traffic' && <TrafficPanel {...data} />}
            {activePanel === 'aircraft' && (
              <AircraftPanel
                {...data}
                requestCrossing={(aircraftId) =>
                  send({ kind: 'REQUEST_CROSSING', aircraftId })
                }
              />
            )}
            {activePanel === 'resources' && <ResourcesPanel {...data} />}
            {activePanel === 'timeline' && <TimelinePanel {...data} />}
            {activePanel === 'view' && (
              <ViewPanel
                scenarioId={scenario.config.scenarioId}
                loadScenario={(scenarioId) =>
                  send({ kind: 'LOAD_SCENARIO', scenarioId })
                }
                selected={selected}
                cameraMode={cameraMode}
                setCameraMode={setCameraMode}
                showRoutes={showRoutes}
                setShowRoutes={setShowRoutes}
                showReservations={showReservations}
                setShowReservations={setShowReservations}
                showNodes={showNodes}
                setShowNodes={setShowNodes}
              />
            )}
          </div>
        </section>
      )}

      {(error || displayError) && (
        <div className="error-banner glass" role="alert">
          <p>{error ?? displayError}</p>
          {!error && (
            <button
              className="icon-button"
              aria-label="Dismiss fullscreen message"
              onClick={() => setDisplayError(null)}
            >
              <Icon name="close" />
            </button>
          )}
        </div>
      )}

      <section className="playback-hud glass" aria-label="Simulation controls">
        <div className="clock-readout">
          <span className="label">SIM TIME</span>
          <strong>{elapsed(state?.tick ?? 0)}</strong>
          <small>
            Tick {state?.tick ?? 0} / {snapshot?.durationTicks ?? 600}
          </small>
        </div>
        <div className="transport">
          <button
            className="primary run-button"
            disabled={!ready || snapshot?.completed}
            onClick={() =>
              send({ kind: snapshot?.paused ? 'RESUME' : 'PAUSE' })
            }
          >
            <Icon name={snapshot?.paused ? 'play' : 'pause'} />
            <span>{snapshot?.paused ? 'Run' : 'Pause'}</span>
          </button>
          <button
            disabled={!ready || !snapshot?.paused || snapshot.completed}
            onClick={() => send({ kind: 'STEP', ticks: 1 })}
            title="Step one fixed tick"
          >
            +0.1s
          </button>
          <button
            disabled={!ready || !snapshot?.paused || snapshot.completed}
            onClick={() => send({ kind: 'STEP', ticks: 10 })}
            title="Step ten fixed ticks"
          >
            +1s
          </button>
          <button
            className="icon-button"
            disabled={!ready}
            onClick={() => send({ kind: 'RESET' })}
            aria-label="Reset simulation"
            title="Reset simulation"
          >
            <Icon name="reset" />
          </button>
        </div>
        <label className="speed-control">
          <span className="label">SPEED</span>
          <span className="select-wrap">
            <select
              aria-label="Playback speed"
              value={snapshot?.rate ?? 1}
              disabled={!ready}
              onChange={(event) => {
                const rate = Number(event.target.value);
                if (rate === 1 || rate === 2 || rate === 5 || rate === 10)
                  send({ kind: 'SET_RATE', rate });
              }}
            >
              {[1, 2, 5, 10].map((rate) => (
                <option key={rate} value={rate}>
                  {rate}×
                </option>
              ))}
            </select>
            <svg viewBox="0 0 12 12" aria-hidden="true">
              <path d="m3 4 3 3 3-3" />
            </svg>
          </span>
        </label>
      </section>
      <div className="scene-help">
        <span>
          {cameraMode === 'follow'
            ? `Following ${selected}`
            : 'Drag to orbit · scroll to zoom'}
        </span>
        <span>Fictional geometry · ENU metres · 0.1s ticks</span>
      </div>
    </div>
  );
}
