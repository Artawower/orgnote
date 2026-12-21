import type Queue from 'better-queue';
import type { SyncPlan } from 'orgnote-api';
import { SyncOperationType } from 'orgnote-api';
import { runWithConcurrency } from 'orgnote-api/utils';
import { toRaw } from 'vue';
import { useQueueStore } from 'src/stores/queue';
import type { SyncQueueTask } from 'src/models/sync-queue-task';
import { SYNC_QUEUE_ID } from 'src/constants/queue-ids';
import { waitForAddedTasks } from './sync-queue-completion';

const SYNC_TASK_INSERT_CONCURRENCY = 25;

const enqueueBatch = async (queue: Queue, tasks: SyncQueueTask[]): Promise<void> => {
  if (!tasks.length) return;
  const queueStore = useQueueStore();
  await waitForAddedTasks(queue, () =>
    runWithConcurrency(tasks, SYNC_TASK_INSERT_CONCURRENCY, (task) =>
      queueStore.add(SYNC_QUEUE_ID, task),
    ),
  );
};

export const enqueuePlanOperations = async (plan: SyncPlan, planId: string): Promise<number> => {
  if (isPlanEmpty(plan)) return 0;
  const queue = useQueueStore().getQueue(SYNC_QUEUE_ID) as Queue | undefined;
  if (!queue) throw new Error('Sync queue is not registered');

  const task =
    (type: SyncOperationType) =>
    (data: SyncQueueTask['data']): SyncQueueTask => ({
      type,
      data: toRaw(data),
      serverTime: plan.serverTime,
      planId,
    });
  const transfers = [
    ...plan.toUpload.map(task(SyncOperationType.Upload)),
    ...plan.toDownload.map(task(SyncOperationType.Download)),
  ];
  await enqueueBatch(queue, transfers);
  const deletions = [
    ...plan.toDeleteLocal.map(task(SyncOperationType.DeleteLocal)),
    ...plan.toDeleteRemote.map(task(SyncOperationType.DeleteRemote)),
  ];
  await enqueueBatch(queue, deletions);
  return transfers.length + deletions.length;
};

export const isPlanEmpty = (plan: SyncPlan): boolean =>
  plan.toUpload.length === 0 &&
  plan.toDownload.length === 0 &&
  plan.toDeleteLocal.length === 0 &&
  plan.toDeleteRemote.length === 0;
