import { defineStore } from 'pinia';
import { computed, reactive, ref, watch } from 'vue';
import { debounce } from 'src/utils/debounce';
import {
  isOrgFile,
  toAbsolutePath,
  withSyncPathLock,
  i18n,
  parseBufferUri,
  type BufferStore,
  type Buffer as OrgBuffer,
  type BufferGuard,
  type FileSystemChange,
  type BufferScheme,
  type BufferProvider,
} from 'orgnote-api';
import { uint8ArrayToBase64, uint8ArrayToText, textToUint8Array, to } from 'orgnote-api/utils';
import { api } from 'src/boot/api';
import { isBufferDirty, matchesBufferOriginal } from 'src/infrastructure/sync/sync-buffer';
import { reporter } from 'src/boot/report';
import { useFileGuardStore } from './file-guard';
import { DEFAULT_SAVE_DELAY_MS, DEFAULT_VALIDATION_DELAY_MS } from 'src/constants/config';
import { useBufferViewStateStore } from './buffer-view-state';
import { createBufferRename } from './buffer-rename';

const SAVE_IGNORE_WINDOW_MS = 300;

const extractErrorMessage = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause;
  if (cause instanceof Error) return cause.message;
  return error.message;
};

const incrementBufferReference = (buffer: OrgBuffer): OrgBuffer => {
  buffer.referenceCount += 1;
  buffer.lastAccessed = new Date();
  return buffer;
};

const initValidationLastContent = (buffer: OrgBuffer): void => {
  if (!buffer.guard?.validation) {
    return;
  }
  buffer.guard.validation.lastValidContent = buffer.text;
};

const isRecentlySaved = (buffer: OrgBuffer): boolean => {
  const lastSavedAt = buffer.metadata.lastSavedAt as number | undefined;
  if (!lastSavedAt) {
    return false;
  }
  return Date.now() - lastSavedAt < SAVE_IGNORE_WINDOW_MS;
};

const shouldIgnoreExternalChange = (buffer: OrgBuffer): boolean =>
  buffer.isSaving || isRecentlySaved(buffer);

export const useBufferStore = defineStore<string, BufferStore>('buffers', (): BufferStore => {
  const buffers = ref<Map<string, OrgBuffer>>(new Map());
  const autoSaveDisposers = new Map<string, () => void>();
  const bufferUnwatchers = new Map<string, () => void>();

  const providerStore = api.core.useBufferProviders();
  const config = api.core.useConfig();

  const savedPaths = new Set<string>();
  const syncAfterBufferSave = debounce(async () => {
    const syncStore = api.core.useSync();
    const paths = [...savedPaths];
    savedPaths.clear();
    const result = await to(() => syncStore.sync(paths), 'Failed to sync after buffer save')();
    if (result.isErr()) {
      reporter.reportWarning(result.error);
    }
  }, () => config.config.editor.saveDelayMs ?? DEFAULT_SAVE_DELAY_MS);

  const getProvider = (scheme: BufferScheme): BufferProvider | undefined => providerStore.get(scheme);

  const saveBuffer = async (buffer: OrgBuffer): Promise<boolean> => {
    if (!isBufferDirty(buffer)) return true;
    const provider = getProvider(buffer.scheme);
    const write = provider?.write?.bind(provider);
    if (!provider || !write) return false;

    buffer.isSaving = true;
    const isFile = buffer.scheme === 'file';
    const key = isFile ? buffer.path : buffer.uri;
    let movedWhileWaiting = false;
    const result = await to(withSyncPathLock, 'Failed to save file')(key, async () => {
      movedWhileWaiting = isFile && buffer.path !== key;
      if (movedWhileWaiting || !isBufferDirty(buffer)) return;
      const content = new Uint8Array(buffer.rawContent);
      if (isFile && !matchesBufferOriginal(buffer, await provider.read(buffer.path))) {
        throw new Error('File changed on disk. Local edits remain unsaved.');
      }
      await write(buffer.path, content);
      buffer.metadata.originalRawContent = new Uint8Array(content);
      buffer.metadata.lastSavedAt = Date.now();
      if (!isFile) return;
      savedPaths.add(toAbsolutePath(buffer.path));
      syncAfterBufferSave();
    });
    buffer.isSaving = false;
    if (result.isOk() && movedWhileWaiting) return saveBuffer(buffer);
    if (result.isOk()) return true;
    reporter.reportError(result.error);
    return false;
  };

  const latestLoadIds = new Map<string, number>();
  let nextLoadId = 0;

  const startLoad = (buffer: OrgBuffer): number => {
    nextLoadId += 1;
    latestLoadIds.set(buffer.uri, nextLoadId);
    return nextLoadId;
  };

  const finishLoad = (buffer: OrgBuffer, loadId: number): boolean => {
    if (latestLoadIds.get(buffer.uri) !== loadId) return false;
    latestLoadIds.delete(buffer.uri);
    return true;
  };

  const applyLoadedContent = (
    buffer: OrgBuffer,
    content: Uint8Array,
    contentBeforeRead: Uint8Array,
  ): void => {
    buffer.isLoading = false;
    const wasLoaded = buffer.metadata.originalRawContent !== undefined;
    // Edits made while a reload was in flight are newer than the file snapshot.
    if (wasLoaded && buffer.rawContent !== contentBeforeRead) return;
    buffer.rawContent = content;
    buffer.metadata.originalRawContent = new Uint8Array(content);
  };

  const loadBufferContent = async (buffer: OrgBuffer): Promise<void> => {
    buffer.isLoading = true;
    const loadId = startLoad(buffer);

    const provider = getProvider(buffer.scheme);
    if (!provider) {
      finishLoad(buffer, loadId);
      const errorMsg = `No provider registered for scheme: ${buffer.scheme}`;
      reporter.reportError(new Error(errorMsg));
      buffer.errors.push(errorMsg);
      buffer.isLoading = false;
      return;
    }

    const contentBeforeRead = buffer.rawContent;
    const result = await to(provider.read.bind(provider), `Failed to load: ${buffer.uri}`)(
      buffer.path,
    );
    if (!finishLoad(buffer, loadId)) return;

    if (result.isErr()) {
      reporter.reportError(result.error);
      buffer.errors.push(extractErrorMessage(result.error));
      buffer.isLoading = false;
      return;
    }

    applyLoadedContent(buffer, result.value, contentBeforeRead);
  };

  const getSaveDelayMs = (): number => config.config.editor.saveDelayMs ?? DEFAULT_SAVE_DELAY_MS;

  const getValidationDelayMs = (): number =>
    config.config.editor.validationDelayMs ?? DEFAULT_VALIDATION_DELAY_MS;

  const buildBufferGuard = (
    uri: string,
    scheme: BufferScheme,
    path: string,
  ): BufferGuard | undefined => {
    const provider = providerStore.get(scheme);
    const isProviderReadonly = !provider?.write;

    const fileGuardStore = useFileGuardStore();
    const isGuardReadonly = fileGuardStore.isReadOnly(path);
    const hasValidator = !!fileGuardStore.getGuard(path)?.validator;

    const isReadonly = isProviderReadonly || isGuardReadonly;

    if (!isReadonly && !hasValidator) {
      return undefined;
    }

    const reason = isProviderReadonly
      ? i18n.BUFFER_READONLY
      : fileGuardStore.getReadOnlyReason(path);

    return {
      readonly: isReadonly,
      reason,
      validation: hasValidator
        ? { status: 'idle', errors: [], lastValidContent: undefined }
        : undefined,
    };
  };

  const bufferTitleFor = (scheme: BufferScheme, path: string): string =>
    providerStore.get(scheme)?.getContext?.(path)?.title ?? (path.split('/').pop() || 'Untitled');

  const createEmptyBuffer = (uri: string, scheme: BufferScheme, path: string): OrgBuffer => {
    const state = reactive({
      rawContent: new Uint8Array() as Uint8Array,
    });

    return reactive({
      uri,
      scheme,
      path,
      title: bufferTitleFor(scheme, path),
      get rawContent() {
        return state.rawContent;
      },
      set rawContent(value: Uint8Array) {
        state.rawContent = value;
      },
      get text() {
        return uint8ArrayToText(state.rawContent);
      },
      get base64() {
        return uint8ArrayToBase64(state.rawContent);
      },
      setText(value: string) {
        state.rawContent = textToUint8Array(value);
      },
      isSaving: false,
      errors: [],
      isLoading: true,
      lastAccessed: new Date(),
      referenceCount: 1,
      metadata: {},
      guard: buildBufferGuard(uri, scheme, path),
    });
  };

  const validateBufferContent = async (path: string, content: string) => {
    const fileGuardStore = useFileGuardStore();
    return fileGuardStore.validate(path, content);
  };

  const formatValidationErrors = (errors: Array<{ message: string }>): string =>
    errors.map((e) => e.message).join('\n');

  const reportValidationErrors = (errors: Array<{ message: string }>): void => {
    const details = formatValidationErrors(errors);
    reporter.reportWarning(details);
  };

  const validateAndSaveBuffer = async (buffer: OrgBuffer): Promise<boolean> => {
    const validation = buffer.guard!.validation!;

    validation.status = 'validating';

    const result = await to(validateBufferContent, `Validation failed for: ${buffer.uri}`)(
      buffer.path,
      buffer.text,
    );

    if (result.isErr()) {
      validation.status = 'invalid';
      validation.errors = [{ message: result.error.message, severity: 'error' }];
      reporter.reportError(result.error);
      return false;
    }

    validation.errors = result.value;
    validation.status = result.value.length === 0 ? 'valid' : 'invalid';

    if (result.value.length > 0) {
      reportValidationErrors(result.value);
      return false;
    }

    const saved = await saveBuffer(buffer);
    validation.lastValidContent = buffer.text;
    return saved;
  };

  const registerAutoSaveDisposer = (
    uri: string,
    stopWatcher: () => void,
    cancelPending: () => void,
  ): void => {
    autoSaveDisposers.set(uri, () => {
      stopWatcher();
      cancelPending();
    });
  };

  const setupValidatedAutoSave = (buffer: OrgBuffer): void => {
    const debouncedValidateAndSave = debounce(
      () => validateAndSaveBuffer(buffer),
      getValidationDelayMs(),
    );
    const stopWatcher = watch(() => buffer.base64, debouncedValidateAndSave);
    registerAutoSaveDisposer(buffer.uri, stopWatcher, debouncedValidateAndSave.cancel);
  };

  const setupRegularAutoSave = (buffer: OrgBuffer): void => {
    const debouncedSave = debounce(() => saveBuffer(buffer), getSaveDelayMs());
    const stopWatcher = watch(() => buffer.base64, debouncedSave);
    registerAutoSaveDisposer(buffer.uri, stopWatcher, debouncedSave.cancel);
  };

  const setupAutoSave = (buffer: OrgBuffer): void => {
    if (buffer.guard?.readonly) {
      return;
    }
    if (buffer.guard?.validation) {
      return setupValidatedAutoSave(buffer);
    }
    setupRegularAutoSave(buffer);
  };

  const handleExternalChange = async (
    buffer: OrgBuffer,
    change: FileSystemChange,
  ): Promise<void> => {
    if (shouldIgnoreExternalChange(buffer) || isBufferDirty(buffer)) {
      return;
    }

    if (change.type === 'delete') {
      buffer.errors.push(i18n.FILE_DELETED_EXTERNALLY);
      return;
    }

    await loadBufferContent(buffer);
  };

  const setupWatcher = (buffer: OrgBuffer): (() => void) | undefined => {
    const provider = providerStore.get(buffer.scheme);
    if (!provider?.watch) {
      return undefined;
    }
    return provider.watch(buffer.path, (change) => void handleExternalChange(buffer, change));
  };

  const allBuffers = computed(() => Array.from(buffers.value.values()));

  const touchFileMeta = async (path: string): Promise<void> => {
    if (!isOrgFile(path)) return;

    const filePath = path.split('/').filter(Boolean);
    const file = await api.infrastructure.fileRepository.getByPath(filePath);
    if (!file) return;

    const result = await to(
      api.infrastructure.fileRepository.save.bind(api.infrastructure.fileRepository),
      `Failed to update touchedAt for file: ${path}`,
    )({
      ...file,
      touchedAt: new Date().toISOString(),
    });

    if (result.isErr()) {
      reporter.reportError(result.error);
    }
  };

  const getOrCreateBuffer = async (uri: string): Promise<OrgBuffer> => {
    const { scheme, path, raw } = parseBufferUri(uri);

    const existing = buffers.value.get(raw);
    if (existing?.errors.length) {
      existing.errors = [];
      await loadBufferContent(existing);
    }
    if (existing) {
      void touchFileMeta(existing.path);
      return incrementBufferReference(existing);
    }
    const buffer = createEmptyBuffer(raw, scheme, path);
    buffers.value.set(raw, buffer);

    await loadBufferContent(buffer);
    initValidationLastContent(buffer);
    setupAutoSave(buffer);
    void touchFileMeta(path);

    const unwatch = setupWatcher(buffer);
    if (unwatch) {
      bufferUnwatchers.set(raw, unwatch);
    }

    return buffer;
  };

  const releaseBuffer = (uri: string): void => {
    const { raw } = parseBufferUri(uri);
    const buffer = buffers.value.get(raw);
    if (!buffer) {
      return;
    }
    buffer.referenceCount = Math.max(0, buffer.referenceCount - 1);
  };

  const getBufferByUri = (uri: string): OrgBuffer | undefined => {
    const { raw } = parseBufferUri(uri);
    return buffers.value.get(raw) ?? bufferRename.aliasFor(raw);
  };

  const saveBufferByUri = async (uri: string): Promise<void> => {
    const buffer = getBufferByUri(uri);
    if (!buffer) {
      return;
    }
    await saveBuffer(buffer);
  };

  const stopWatch = (uri: string): void => {
    bufferUnwatchers.get(uri)?.();
    bufferUnwatchers.delete(uri);
  };

  const stopAutoSave = (uri: string): void => {
    autoSaveDisposers.get(uri)?.();
    autoSaveDisposers.delete(uri);
  };

  const closeBuffer = async (
    uri: string,
    force = false,
    requireUnused = false,
  ): Promise<boolean> => {
    const { raw } = parseBufferUri(uri);
    const buffer = buffers.value.get(raw);
    if (!buffer) {
      return true;
    }
    if (isBufferDirty(buffer) && !force) {
      return false;
    }
    await saveBufferByUri(raw);
    if (buffer.scheme === 'file' && isBufferDirty(buffer)) return false;
    if (requireUnused && buffer.referenceCount > 0) return false;
    buffers.value.delete(raw);
    stopAutoSave(raw);
    stopWatch(raw);
    return true;
  };

  const fileBuffers = (path: string): OrgBuffer[] =>
    allBuffers.value.filter((b) => b.scheme === 'file' && toAbsolutePath(b.path) === path);

  const saveWithGuards = (buffer: OrgBuffer): Promise<boolean> =>
    buffer.guard?.validation ? validateAndSaveBuffer(buffer) : saveBuffer(buffer);

  const matchesDisk = async (buffer: OrgBuffer): Promise<boolean> => {
    const provider = getProvider(buffer.scheme);
    if (!provider) return false;
    const read = await to(() => provider.read(buffer.path))();
    return read.isOk() && matchesBufferOriginal(buffer, read.value);
  };

  const isOpen = (buffer: OrgBuffer): boolean => buffers.value.get(buffer.uri) === buffer;

  const holdAutoSave = (buffer: OrgBuffer) => {
    stopAutoSave(buffer.uri);
    return (): void => {
      if (!isOpen(buffer)) return;
      setupAutoSave(buffer);
      if (!buffer.guard?.readonly && isBufferDirty(buffer)) void saveWithGuards(buffer);
    };
  };

  const rebind = (buffer: OrgBuffer, previousUri: string): void => {
    stopWatch(previousUri);
    buffers.value.set(buffer.uri, buffer);
    buffers.value.delete(previousUri);
    buffer.title = bufferTitleFor(buffer.scheme, buffer.path);
    buffer.guard = buildBufferGuard(buffer.uri, 'file', buffer.path);
    const unwatch = setupWatcher(buffer);
    if (unwatch) bufferUnwatchers.set(buffer.uri, unwatch);
    useBufferViewStateStore().moveBuffer(previousUri, buffer.uri);
  };

  const bufferRename = createBufferRename({
    fileBuffers,
    save: saveWithGuards,
    matchesDisk,
    holdAutoSave,
    rebind,
  });

  const saveAllBuffers = async (): Promise<void> => {
    await Promise.all(allBuffers.value.map(saveBuffer));
  };

  const cleanupUnusedBuffers = (): void => {
    allBuffers.value
      .filter((b) => b.referenceCount === 0)
      .forEach((b) => void closeBuffer(b.uri, false, true));
  };

  return {
    buffers,
    allBuffers,
    getOrCreateBuffer,
    releaseBuffer,
    closeBuffer,
    getBufferByUri,
    saveAllBuffers,
    renameFile: bufferRename.renameFile,
    getFileBuffers: fileBuffers,
    cleanup: cleanupUnusedBuffers,
  };
});
