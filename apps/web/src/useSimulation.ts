import { useCallback, useEffect, useState } from 'react';
import type {
  DebugSnapshot,
  SimulationCommand,
  SimulationResponse,
} from '../../../packages/shared/src/simulation-protocol.js';

export function useSimulation() {
  const [worker, setWorker] = useState<Worker | null>(null);
  const [snapshot, setSnapshot] = useState<DebugSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const instance = new Worker(
      new URL('./simulation.worker.ts', import.meta.url),
      { type: 'module' },
    );
    instance.onmessage = (event: MessageEvent<SimulationResponse>) => {
      if (event.data.kind === 'SNAPSHOT') setSnapshot(event.data.snapshot);
      else setError(event.data.message);
    };
    instance.onerror = () => {
      setError('The simulation worker stopped. Reload the page to restart.');
      instance.terminate();
      setWorker(null);
    };
    setWorker(instance);
    const pauseWhenHidden = () => {
      if (document.hidden)
        instance.postMessage({ kind: 'PAUSE' } satisfies SimulationCommand);
    };
    document.addEventListener('visibilitychange', pauseWhenHidden);
    return () => {
      document.removeEventListener('visibilitychange', pauseWhenHidden);
      instance.terminate();
    };
  }, []);
  const send = useCallback(
    (command: SimulationCommand) => {
      setError(null);
      worker?.postMessage(command);
    },
    [worker],
  );
  return { snapshot, send, error, ready: worker !== null && snapshot !== null };
}
