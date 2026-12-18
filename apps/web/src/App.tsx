import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  debugScenarioOptions,
  getDebugScenario,
} from '../../../packages/simulation/src/debug-scenarios.js';
import { isDebugScenarioId } from '../../../packages/shared/src/simulation-protocol.js';
import type { CameraMode } from './camera-framing.js';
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
import { colorOf, elapsed, getRoster, isHolding } from './presentation.js';

const Scene = lazy(() => import('./Scene.js'));
type Panel = 'traffic' | 'aircraft' | 'resources' | 'timeline' | 'view';
const tools: { id: Panel; label: string; icon: IconName }[] = [
  { id: 'traffic', label: 'Traffic', icon: 'traffic' },
  { id: 'aircraft', label: 'Aircraft', icon: 'aircraft' },
  { id: 'resources', label: 'Resources', icon: 'resources' },
  { id: 'timeline', label: 'Timeline', icon: 'timeline' },
  { id: 'view', label: 'Display', icon: 'view' },
];
const cameras: { id: CameraMode; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'airport', label: 'Airport' },
  { id: 'top', label: 'Top' },
  { id: 'follow', label: 'Follow' },
];
const rates = [1, 2, 5, 10] as const;
/** Side panel width plus its margins; narrower windows overlay the scene instead. */
const sidePanelPx = 378,
  wideWindowPx = 1000;

function useWindowWidth(): number {
  const [width, setWidth] = useState(window.innerWidth);
  useEffect(() => {
    const update = () => setWidth(window.innerWidth);
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return width;
}

export function App() {
  const { snapshot, send, error, ready } = useSimulation();
  const [selected, setSelected] = useState('SIM101');
  const [cameraMode, setCameraMode] = useState<CameraMode>('overview');
  const [showRoutes, setShowRoutes] = useState(true);
  const [showReservations, setShowReservations] = useState(true);
  const [showNodes, setShowNodes] = useState(false);
  const windowWidth = useWindowWidth();
  const [activePanel, setActivePanel] = useState<Panel | null>(() =>
    window.innerWidth > wideWindowPx ? 'traffic' : null,
  );
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenAvailable, setFullscreenAvailable] = useState(false);
  const [displayError, setDisplayError] = useState<string | null>(null);
  const shell = useRef<HTMLDivElement>(null);
  const panelHeading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const previousPanel = useRef<Panel | null>(activePanel);
  const state = snapshot?.state;
  const scenario = useMemo(
    () => getDebugScenario(state?.scenarioId ?? 'SYNTHETIC-TRAFFIC-01'),
    [state?.scenarioId],
  );
  const { config } = scenario;
  const roster = useMemo(() => getRoster(config), [config]);
  useEffect(() => {
    if (!roster.some((item) => item.id === selected) && roster[0])
      setSelected(roster[0].id);
  }, [roster, selected]);

  const present = Object.values(state?.aircraft ?? {}).filter(
    (item) => item.phase !== 'EXITED',
  );
  const canFollow = present.some((item) => item.id === selected);
  // Once the followed aircraft leaves the map there is nothing to track.
  const activeCamera: CameraMode =
    cameraMode === 'follow' && !canFollow ? 'overview' : cameraMode;
  const holding = present.filter(isHolding).length;
  const primary = config.runways ? 'Runway' : 'Intersection';
  const reservation = Object.values(state?.reservations ?? {}).find(
    (item) =>
      item.status === 'ACTIVE' &&
      item.resourceId ===
        (config.runways?.physicalRunways[0]?.protectedZoneId ??
          'DEMO_INTERSECTION'),
  );
  const status = !ready
    ? 'Connecting'
    : snapshot?.completed
      ? 'Complete'
      : snapshot?.paused
        ? 'Paused'
        : 'Running';
  const duration = snapshot?.durationTicks ?? scenario.durationTicks;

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
    if (activePanel !== previousPanel.current) {
      if (activePanel) panelHeading.current?.focus();
      else if (trigger.current?.isConnected) trigger.current.focus();
      else
        document
          .getElementById(`panel-toggle-${previousPanel.current}`)
          ?.focus();
    }
    previousPanel.current = activePanel;
  }, [activePanel]);

  const togglePlayback = () => {
    if (ready && !snapshot?.completed)
      send({ kind: snapshot?.paused ? 'RESUME' : 'PAUSE' });
  };
  const toggleFollow = () =>
    setCameraMode(
      activeCamera === 'follow'
        ? 'overview'
        : canFollow
          ? 'follow'
          : cameraMode,
    );
  const onKey = useRef<(event: KeyboardEvent) => void>(() => {});
  onKey.current = (event) => {
    if (event.key === 'Escape') setActivePanel(null);
    // Leave keys alone while a control that uses them has focus.
    const target = event.target instanceof Element ? event.target : null;
    if (
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.repeat ||
      target?.closest('button, input, select, summary, a')
    )
      return;
    if (event.key === ' ') {
      event.preventDefault();
      togglePlayback();
    } else if (event.key.toLowerCase() === 'f') toggleFollow();
  };
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKey.current(event);
    document.addEventListener('keydown', listen);
    return () => document.removeEventListener('keydown', listen);
  }, []);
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
  const data = { snapshot, config, roster, selected, select: inspect };
  const title = tools.find((tool) => tool.id === activePanel)?.label;
  const sidePanelOpen = activePanel !== null && activePanel !== 'timeline';

  return (
    <div className="simulation-shell" ref={shell}>
      <main className="scene-stage" aria-label="Synthetic airport simulation">
        {snapshot ? (
          <Suspense
            fallback={<div className="scene-fallback">Preparing 3D view…</div>}
          >
            <Scene
              snapshot={snapshot}
              config={config}
              roster={roster}
              selected={selected}
              select={inspect}
              cameraMode={activeCamera}
              coveredRightPx={
                sidePanelOpen && windowWidth > wideWindowPx ? sidePanelPx : 0
              }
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
          <h1>
            SEA <span>Simulator</span>
          </h1>
        </div>
        <label className="scenario-picker" title="Switching resets the run">
          <span className="label">SCENARIO</span>
          <span className="select-wrap">
            <select
              aria-label="Simulation scenario"
              value={config.scenarioId}
              disabled={!ready}
              onChange={(event) => {
                const scenarioId = event.target.value;
                if (isDebugScenarioId(scenarioId))
                  send({ kind: 'LOAD_SCENARIO', scenarioId });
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
        <div className="top-stats">
          <span>
            <strong>{present.length}</strong> active
          </span>
          <span
            className={holding ? 'holding' : ''}
            title="Waiting for a controller or another aircraft, in the air or on the ground"
          >
            <strong>{holding}</strong> waiting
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
            {tool.id === 'traffic' && present.length > 0 && (
              <small className="tool-count">{present.length}</small>
            )}
          </button>
        ))}
      </nav>

      <div className={`scene-bar ${sidePanelOpen ? 'panel-visible' : ''}`}>
        <div className="scene-status glass">
          <span
            className="legend-swatch"
            style={{ background: colorOf(roster, reservation?.aircraftId) }}
          />
          <span>
            {reservation
              ? `${primary} held by ${reservation.aircraftId}`
              : `${primary} available`}
          </span>
        </div>
        <div className="segmented glass" role="group" aria-label="Camera view">
          {cameras.map((camera) => (
            <button
              key={camera.id}
              aria-pressed={activeCamera === camera.id}
              disabled={camera.id === 'follow' && !canFollow}
              onClick={() => setCameraMode(camera.id)}
              title={
                camera.id === 'follow' ? `Follow ${selected} (F)` : undefined
              }
            >
              {camera.label}
            </button>
          ))}
        </div>
      </div>

      {activePanel && (
        <section
          id="data-panel"
          className={`floating-panel glass ${activePanel === 'timeline' ? 'timeline-panel' : 'side-panel'}`}
          aria-labelledby="panel-title"
        >
          <header className="panel-heading">
            <h2 id="panel-title" ref={panelHeading} tabIndex={-1}>
              {title}
            </h2>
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
                following={activeCamera === 'follow'}
                toggleFollow={toggleFollow}
              />
            )}
            {activePanel === 'resources' && <ResourcesPanel {...data} />}
            {activePanel === 'timeline' && (
              <TimelinePanel key={config.scenarioId} {...data} />
            )}
            {activePanel === 'view' && (
              <ViewPanel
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
        <progress
          className="run-progress"
          aria-label="Scenario progress"
          max={duration}
          value={state?.tick ?? 0}
        />
        <div className="clock-readout">
          <span className="label">SIM TIME</span>
          <strong>{elapsed(state?.tick ?? 0)}</strong>
          <small>of {elapsed(duration)}</small>
        </div>
        <div className="transport">
          <button
            className="primary run-button"
            disabled={!ready || snapshot?.completed}
            onClick={togglePlayback}
            title="Run or pause (Space)"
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
        <div className="segmented" role="group" aria-label="Playback speed">
          {rates.map((rate) => (
            <button
              key={rate}
              aria-pressed={(snapshot?.rate ?? 1) === rate}
              disabled={!ready}
              onClick={() => send({ kind: 'SET_RATE', rate })}
            >
              {rate}×
            </button>
          ))}
        </div>
      </section>
      <div className="scene-help">
        <span>
          {activeCamera === 'follow'
            ? `Following ${selected}`
            : 'Drag to orbit · scroll to zoom'}
        </span>
        <span>Fictional layout · not for navigation</span>
      </div>
    </div>
  );
}
