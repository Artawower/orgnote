import { to } from 'orgnote-api/utils';
import type Queue from 'better-queue';

type TaskOutcome =
  | { status: 'finished' }
  | { status: 'failed'; error: unknown };

class SyncQueueTaskFailedError extends Error {
  constructor(taskId: string, cause: unknown) {
    super(`Sync queue task failed: ${taskId}`, { cause });
    this.name = 'SyncQueueTaskFailedError';
  }
}

class SyncQueueInsertionError extends Error {
  constructor(cause: unknown) {
    super('Failed to insert sync queue tasks', { cause });
    this.name = 'SyncQueueInsertionError';
  }
}

const createCompletionState = () => ({
  completion: Promise.withResolvers<void>(),
  outcomes: new Map<string, TaskOutcome>(),
  pending: undefined as Set<string> | undefined,
  taskIds: [] as string[],
});

type CompletionState = ReturnType<typeof createCompletionState>;

interface TaskListeners {
  onTaskFinish: (taskId: string) => void;
  onTaskFailed: (taskId: string, error: unknown) => void;
}

const removeTaskListeners = (queue: Queue, listeners: TaskListeners): void => {
  queue.removeListener('task_finish', listeners.onTaskFinish);
  queue.removeListener('task_failed', listeners.onTaskFailed);
};

const rejectCompletion = (
  state: CompletionState,
  queue: Queue,
  listeners: TaskListeners,
  error: Error
): void => {
  removeTaskListeners(queue, listeners);
  state.completion.reject(error);
};

const settleCompletion = (
  state: CompletionState,
  queue: Queue,
  listeners: TaskListeners
): void => {
  if (state.pending?.size !== 0) return;

  const failedTaskId = state.taskIds.find(
    (taskId) => state.outcomes.get(taskId)?.status === 'failed'
  );
  if (failedTaskId) {
    const outcome = state.outcomes.get(failedTaskId);
    const cause = outcome?.status === 'failed' ? outcome.error : undefined;
    rejectCompletion(
      state,
      queue,
      listeners,
      new SyncQueueTaskFailedError(failedTaskId, cause)
    );
    return;
  }

  removeTaskListeners(queue, listeners);
  state.completion.resolve();
};

const createTaskListeners = (
  state: CompletionState,
  queue: Queue
): TaskListeners => {
  const listeners: TaskListeners = {
    onTaskFinish: (taskId) => {
      state.outcomes.set(taskId, { status: 'finished' });
      if (state.pending?.delete(taskId)) settleCompletion(state, queue, listeners);
    },
    onTaskFailed: (taskId, error) => {
      state.outcomes.set(taskId, { status: 'failed', error });
      if (state.pending?.delete(taskId)) settleCompletion(state, queue, listeners);
    },
  };
  return listeners;
};

export const waitForAddedTasks = async (
  queue: Queue,
  addTasks: () => Promise<string[]>
): Promise<void> => {
  const state = createCompletionState();
  const listeners = createTaskListeners(state, queue);
  queue.on('task_finish', listeners.onTaskFinish);
  queue.on('task_failed', listeners.onTaskFailed);

  const added = await to(addTasks)();
  if (added.isErr()) {
    removeTaskListeners(queue, listeners);
    throw new SyncQueueInsertionError(added.error);
  }
  state.taskIds = added.value;
  state.pending = new Set(added.value.filter((id) => !state.outcomes.has(id)));
  settleCompletion(state, queue, listeners);
  return state.completion.promise;
};
