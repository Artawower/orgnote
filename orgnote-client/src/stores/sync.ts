import { createSyncExecutor } from 'src/infrastructure/sync/sync-executor';
import { getBaseContentStore } from 'src/infrastructure/stores/base-content-store';
import { isDirtySyncFile } from 'src/infrastructure/sync/sync-buffer';
import { useBufferStore } from './buffer';
import { getDatabase } from 'src/infrastructure/repositories';
import { createConflictStore } from 'src/infrastructure/stores/conflict-store';
import { getActivePinia } from 'pinia';
import {
  retrySyncCycle,
  withSyncWriter,
  transientSyncFailure,
} from 'src/infrastructure/sync/sync-cycle';
import { ref, shallowRef, toRaw, watch } from 'vue';
import type { SyncPlan, SyncStore, ConflictStore, NotificationConfig } from 'orgnote-api';
import {
  inspectConflict,
  resolveConflict,
  captureSyncReplay,
  ConflictStorageError,
  getSyncCheckpoint,
  requireSyncGeneration,
  SyncReviewRequiredError,
  createSyncPlan,
  needsFullVerification,
  hasConflict,
  I18N,
  InvalidSyncResponseError,
  protectDeletionSources,
  recoverState,
  recoverConflicts,
  replicateConflicts,
  hashContent,
} from 'orgnote-api';
import { reporter } from 'src/boot/report';
import { api as http, sdk } from 'src/boot/axios';
import { getApiBaseUrl } from 'src/utils/server-endpoints';
import {
  bindBaseStore,
  bindSyncPlan,
  persistSyncPosition,
  resetSyncData,
  rotateSyncEpoch,
  type BoundSyncData,
  type SyncProfile,
} from 'src/infrastructure/sync/sync-binding';
import { to } from 'orgnote-api/utils';
import { enqueuePlanOperations, isPlanEmpty } from 'src/infrastructure/sync';
import { useFileSystemManagerStore } from './file-system-manager';
import { api } from 'src/boot/api';
import { withCoalescing } from 'src/utils/with-coalescing';
import axios from 'axios';
import { i18n } from 'src/boot/i18n';
import { recordConfigPlanEvent } from 'src/infrastructure/config/config-lifecycle-record';
import { defineStorageBoundStore } from 'src/infrastructure/stores/storage-bound-store';
import { canUseRemoteAccountFeatures } from 'src/utils/server-capabilities';
import { useServerEnvironmentStore } from './server-environment';
import { isSyncFrozen } from 'src/utils/local-data-wipe';

const httpUpgradeRequired = 426;
const rootPath = '/';
const contentHashCheckEnabled = true;
const invalidSyncResponseNotificationId = 'sync-invalid-api-response';

type Binding = ReturnType<typeof bindSyncPlan> & { conflicts?: ConflictStore };
const isSyncError = (error: Error, name: string): boolean =>
  error.name === name || (error.cause instanceof Error && error.cause.name === name);

type PathNotice = Pick<NotificationConfig, 'id' | 'message' | 'onClick' | 'actionCommand'>;

const notifyPaths = (notice: PathNotice, paths: string[]): void => {
  if (!paths.length) return;
  api.core.useNotifications().notify({
    ...notice,
    description: paths.join('\n'),
    level: 'warning',
    stored: true,
  });
};

const conflictNotice = (id: string): PathNotice => ({
  id,
  message: i18n.global.t(I18N.SYNC_CONFLICT_REVIEW),
  actionCommand: I18N.REVIEW_CONFLICTS,
  onClick: () => void api.core.useCommands().execute(I18N.REVIEW_CONFLICTS),
});

export const useSyncStore = defineStorageBoundStore<'sync', SyncStore>(
  'sync',
  () => {
    const currentPlan = ref<SyncPlan | null>(null);
    const stateData = ref<BoundSyncData | null>({ files: {} });
    const isVersionIncompatible = ref(false);

    const pinia = getActivePinia();
    let binding: Binding | undefined;
    let authGeneration = 0;
    // Startup, resets and account changes rehash the vault; other plans trust unchanged stats.
    let lastVerifiedAt = 0;
    let verification: { plan: SyncPlan; startedAt: number; request: number } | undefined;
    // Forced full passes are numbered so a pass only settles the requests it saw start.
    let verificationRequested = 0;
    let verificationSettled = 0;
    const requestFullVerification = (): void => {
      verificationRequested++;
    };
    // Storage resets can instantiate this store before the API is bootstrapped.
    const auth = shallowRef<ReturnType<typeof api.core.useAuth>>();
    watch(
      [() => auth.value?.user?.id, () => auth.value?.token],
      () => {
        authGeneration++;
        lastVerifiedAt = 0;
        binding = undefined;
        currentPlan.value = null;
      },
      { flush: 'sync' },
    );

    const currentProfile = (): SyncProfile | undefined => {
      const user = auth.value?.user;
      const { config } = api.core.useConfig();
      const { currentSession: session } = useFileSystemManagerStore();
      if (!session || !user?.id || isVersionIncompatible.value) return;
      if (!canUseRemoteAccountFeatures(user, useServerEnvironmentStore().isSelfHosted)) return;
      if (config.synchronization.type === 'none') return;
      const server = getApiBaseUrl(config.network.apiUrl);
      const identity = JSON.stringify([
        server,
        user.id,
        session.fsName,
        session.root,
        session.storageKey,
      ]);
      return { session, identity, authGeneration };
    };

    const getBinding = (planId: string): Binding | undefined =>
      binding && binding.planId === planId && binding.isCurrent() ? binding : undefined;

    const isVersionError = (error: Error): boolean => {
      return axios.isAxiosError(error) && error.response?.status === httpUpgradeRequired;
    };

    const reportInvalidSyncResponse = (error: InvalidSyncResponseError): null => {
      reporter.reportError(error, {
        id: invalidSyncResponseNotificationId,
        message: i18n.global.t(I18N.SYNC_INVALID_API_RESPONSE),
        stored: true,
      });
      return null;
    };

    const handleSyncError = (error: Error): null => {
      if (isVersionError(error)) {
        isVersionIncompatible.value = true;
        return null;
      }

      if (error instanceof InvalidSyncResponseError) {
        return reportInvalidSyncResponse(error);
      }

      reporter.reportError(error);
      return null;
    };

    const buildPlan = async (active: Binding, retry: boolean, changedPaths?: readonly string[]): Promise<SyncPlan | null> => {
      const { state, fs } = active;
      const startedAt = Date.now();
      const request = verificationRequested;
      const verifyAll =
        request > verificationSettled || needsFullVerification(lastVerifiedAt, startedAt);
      const planResult = await to(createSyncPlan)({
        fs,
        api: sdk.sync,
        state,
        rootPath: rootPath,
        enableContentHashCheck: contentHashCheckEnabled,
        reuseVerifiedHashes: !verifyAll,
        changedPaths,
      });
      if (planResult.isErr()) {
        if (retry && transientSyncFailure(planResult.error)) throw planResult.error;
        return handleSyncError(planResult.error);
      }

      if (!active.isCurrent()) return null;
      binding = active;
      recordConfigPlanEvent(planResult.value);
      verification = verifyAll ? { plan: planResult.value, startedAt, request } : undefined;
      currentPlan.value = planResult.value;
      return planResult.value;
    };

    const getConflictStore = async (): Promise<ConflictStore | undefined> => {
      auth.value ??= api.core.useAuth();
      const profile = currentProfile();
      const db = getDatabase();
      if (!profile || !db) return;
      const scope = await hashContent(new TextEncoder().encode(profile.identity));
      if (currentProfile()?.identity !== profile.identity) return;
      return createConflictStore(db, scope);
    };

    const recoverBinding = async (active: Binding) => {
      await recoverState(active.state);
      active.conflicts = await getConflictStore();
      if (!active.isCurrent()) return;
      if (!active.conflicts) throw new ConflictStorageError();
      await recoverConflicts(active.state, active.conflicts);
    };

    const createPlanAction = async (retry = false, changedPaths?: readonly string[]): Promise<SyncPlan | null> => {
      if (isSyncFrozen()) return null;
      auth.value ??= api.core.useAuth();
      const profile = currentProfile();
      if (!profile) return null;
      binding = undefined;
      currentPlan.value = null;
      const bound = to(bindSyncPlan)(stateData, profile, currentProfile);
      if (bound.isErr()) return handleSyncError(bound.error);
      const { isCurrent } = bound.value;
      const recoverResult = await to(recoverBinding)(bound.value);
      if (recoverResult.isErr()) return handleSyncError(recoverResult.error);

      if (!isCurrent()) return null;
      return buildPlan(bound.value, retry, changedPaths);
    };

    const notifyUnresolvedPaths = (plan: SyncPlan): void => {
      const conflicts = Object.entries(stateData.value?.files ?? {})
        .filter(([, file]) => hasConflict(file))
        .map(([path, file]) => (file.conflictPath ? `${path} → ${file.conflictPath}` : path));
      notifyPaths(conflictNotice('sync-conflicts'), conflicts);
      notifyPaths(
        { id: 'sync-blocked', message: i18n.global.t(I18N.SYNC_BLOCKED_PATHS) },
        plan.blocked ?? [],
      );
    };

    const requireBinding = (plan: SyncPlan, expected = binding): Binding => {
      if (
        binding !== expected ||
        !binding?.isCurrent() ||
        toRaw(currentPlan.value) !== toRaw(plan)
      ) {
        throw new SyncReviewRequiredError('stalePlan');
      }
      return binding;
    };

    const pinGeneration = (plan: SyncPlan, active: Binding): void => {
      const data = stateData.value;
      if (!data || getSyncCheckpoint(data) !== active.checkpoint)
        throw new SyncReviewRequiredError('checkpoint');
      if (data.generation) requireSyncGeneration(data, plan.generation);
      if (plan.generation && !data.generation) {
        const pinned = { ...data, generation: plan.generation };
        persistSyncPosition(pinned);
        stateData.value = pinned;
      }
    };

    const copySnapshots = async (plan: SyncPlan, active: Binding): Promise<void> => {
      if (!plan.conflicts || !active.conflicts) return;
      const result = await to(replicateConflicts)(plan, {
        ...active,
        conflicts: active.conflicts,
        api: http,
      });
      requireBinding(plan, active);
      if (result.isOk())
        notifyPaths(
          conflictNotice('sync-new-snapshots'),
          result.value.received.map((ref) => ref.path),
        );
      if (result.isErr() || result.value.failed)
        api.core.useNotifications().notify({
          id: 'sync-replication-failed',
          level: 'warning',
          message: i18n.global.t(I18N.SYNC_REPLICATION_FAILED),
        });
    };

    const transferFiles = async (plan: SyncPlan, active: Binding): Promise<void> => {
      const transfers = isPlanEmpty(plan)
        ? undefined
        : await to(enqueuePlanOperations)(plan, active.planId);
      requireBinding(plan, active);
      await copySnapshots(plan, active);
      requireBinding(plan, active);
      if (transfers?.isErr()) throw transfers.error;
    };

    const applyPlan = async (plan: SyncPlan, active: Binding): Promise<void> => {
      pinGeneration(plan, active);
      await protectDeletionSources(plan, active.state);
      await transferFiles(plan, active);
      notifyUnresolvedPaths(plan);
      if (plan.blocked?.length || Object.values(stateData.value?.files ?? {}).some(hasConflict))
        return captureSyncReplay(plan, active.state);
      if (plan.unchangedPaths.length) {
        await active.state.setSyncedAt(plan.unchangedPaths, plan.serverTime);
      }
      if (plan.checkpoint && plan.generation) {
        requireBinding(plan, active);
        await active.state.setCheckpoint?.(plan.checkpoint, plan.generation);
      }
    };

    const executePlan = async (plan: SyncPlan): Promise<void> => {
      const active = requireBinding(plan);
      const result = await to(applyPlan)(plan, active);
      if (
        result.isErr() &&
        binding === active &&
        active.isCurrent() &&
        stateData.value &&
        stateData.value.generation === plan.generation &&
        getSyncCheckpoint(stateData.value) === active.checkpoint
      ) {
        const replay = await to(captureSyncReplay)(plan, active.state);
        if (replay.isErr()) handleSyncError(replay.error);
      }
      if (binding === active) {
        binding = undefined;
        currentPlan.value = null;
      }
      if (result.isErr()) throw result.error;
      // A failed full pass must not let a later plan trust stats it never confirmed.
      if (verification?.plan !== plan) return;
      lastVerifiedAt = verification.startedAt;
      verificationSettled = Math.max(verificationSettled, verification.request);
    };

    const getInvalidatedPaths = (): Set<string> =>
      new Set(
        Object.entries(stateData.value?.files ?? {})
          .filter(([, file]) => !file.syncedAt)
          .map(([path]) => path),
      );

    const runSyncIteration = async (paths?: readonly string[]): Promise<boolean> => {
      const invalidatedBefore = getInvalidatedPaths();
      const plan = await createPlanAction(true, paths);
      if (!plan) {
        if (paths?.length) requestFullVerification();
        return false;
      }

      const active = binding;
      const result = await to(executePlan)(plan);
      if (!active?.isCurrent()) return false;
      if (result.isErr()) {
        if (isSyncError(result.error, 'SyncReplanError')) {
          // A replan after a stale observation must not trust the stats that went stale.
          requestFullVerification();
          return true;
        }
        if (paths?.length) requestFullVerification();
        if (isSyncError(result.error, 'SyncConflictError')) return false;
        if (transientSyncFailure(result.error)) throw result.error;
        handleSyncError(result.error);
        return false;
      }
      return [...getInvalidatedPaths()].some((path) => !invalidatedBefore.has(path));
    };

    const runSyncCycle = async (paths?: readonly string[]): Promise<void> => {
      if (await runSyncIteration(paths)) await runSyncIteration();
    };

    const runAsWriter = async <T>(run: () => Promise<T>): Promise<T> =>
      withSyncWriter(async () => {
        const store = useSyncStore(pinia);
        store.$hydrate?.();
        return run();
      });

    const reviewContext = async () => {
      auth.value ??= api.core.useAuth();
      const profile = currentProfile();
      if (!profile) throw new SyncReviewRequiredError('profile');
      const active = bindSyncPlan(stateData, profile, currentProfile);
      const conflicts = await getConflictStore();
      if (!conflicts || !active.isCurrent()) throw new ConflictStorageError();
      await recoverConflicts(active.state, conflicts);
      return {
        ...active, conflicts, api: http,
        executor: createSyncExecutor(stateData.value?.generation),
        serverTime: new Date().toISOString(),
        baseStore: bindBaseStore(getBaseContentStore(), active.epoch),
        isDirtyFile: (path: string) => isDirtySyncFile(useBufferStore(pinia), path),
        persist: () => {
          if (!stateData.value || !active.isCurrent()) throw new SyncReviewRequiredError('profile');
          persistSyncPosition(stateData.value);
        },
      };
    };

    const pending = new Set<string>();
    let listAll = false;
    const drain = withCoalescing(async () => {
      if (listAll && pending.size) requestFullVerification();
      const paths = listAll ? undefined : [...pending];
      pending.clear();
      listAll = false;
      const result = await to(retrySyncCycle)(() => runAsWriter(() => runSyncCycle(paths)));
      if (result.isOk()) return;
      if (paths?.length) requestFullVerification();
      handleSyncError(result.error);
    });

    const sync: SyncStore['sync'] = (paths) => {
      if (!paths?.length) listAll = true;
      paths?.forEach((path) => pending.add(path));
      return drain();
    };

    const reset = async (): Promise<void> => {
      const epoch = rotateSyncEpoch();
      lastVerifiedAt = 0;
      binding = undefined;
      stateData.value = resetSyncData(stateData.value, epoch);
      currentPlan.value = null;
    };

    return {
      getBinding,
      getConflictStore,
      inspectConflict: (id) => runAsWriter(async () => inspectConflict(await reviewContext(), id)),
      resolveConflict: (request) => runAsWriter(async () => {
        binding = undefined;
        currentPlan.value = null;
        await resolveConflict(await reviewContext(), request);
      }),
      currentPlan,
      stateData,
      createPlan: () => runAsWriter(() => createPlanAction()),
      executePlan: (plan) => runAsWriter(() => executePlan(plan)),
      sync,
      requestFullVerification,
      reset,
      $resetStorage: reset,
    };
  },
  {
    persist: {
      pick: ['stateData'],
    },
  },
);
