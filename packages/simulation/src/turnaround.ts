import type {
  TurnaroundTaskDefinition,
  TurnaroundTaskState,
} from '../../../src/contracts.js';
import { assertTickCount } from './clock.js';
import { compareIds } from './resources.js';

/** Validate before creating state; stable task ordering makes input order immaterial. */
export function createTurnaroundTasks(
  definitions: readonly TurnaroundTaskDefinition[],
): TurnaroundTaskState[] {
  const tasks = new Map<string, TurnaroundTaskDefinition>();
  if (!definitions.length) throw new Error('Turnaround requires service tasks');
  for (const task of definitions) {
    assertTickCount(task.durationTicks);
    if (!task.id || !task.label || tasks.has(task.id) || !task.durationTicks)
      throw new Error('Invalid or duplicate turnaround task');
    tasks.set(task.id, task);
  }
  const visiting = new Set<string>(),
    visited = new Set<string>();
  const visit = (id: string): void => {
    if (visiting.has(id))
      throw new Error('Turnaround dependencies contain a cycle');
    if (visited.has(id)) return;
    const task = tasks.get(id);
    if (!task) throw new Error('Unknown turnaround dependency');
    if (new Set(task.dependsOn).size !== task.dependsOn.length)
      throw new Error('Duplicate turnaround dependency');
    visiting.add(id);
    task.dependsOn.forEach(visit);
    visiting.delete(id);
    visited.add(id);
  };
  tasks.forEach((_, id) => visit(id));
  assertTickCount(
    definitions.reduce((sum, task) => sum + task.durationTicks, 0),
  );
  return structuredClone([...definitions])
    .sort((a, b) => compareIds(a.id, b.id))
    .map((task) => ({ ...task, status: 'PENDING' }));
}

/** Complete due tasks before starting newly eligible work at the same fixed tick. */
export function advanceTurnaroundTasks(
  tasks: TurnaroundTaskState[],
  tick: number,
  changed: (task: TurnaroundTaskState) => void,
): boolean {
  for (const task of tasks) {
    if (
      task.status === 'ACTIVE' &&
      tick >= task.startedTick! + task.durationTicks
    ) {
      task.status = 'COMPLETED';
      task.completedTick = tick;
      changed(task);
    }
  }
  for (const task of tasks) {
    if (
      task.status === 'PENDING' &&
      task.dependsOn.every(
        (id) =>
          tasks.find((dependency) => dependency.id === id)?.status ===
          'COMPLETED',
      )
    ) {
      assertTickCount(tick + task.durationTicks);
      task.status = 'ACTIVE';
      task.startedTick = tick;
      changed(task);
    }
  }
  return tasks.every((task) => task.status === 'COMPLETED');
}
