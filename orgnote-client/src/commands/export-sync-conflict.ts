import { nativeMobileOnly } from 'src/utils/platform-specific';
import { fileBaseName } from 'src/utils/file-path';
import { I18N, type ConflictSide, type ConflictStore } from 'orgnote-api';
import { to } from 'orgnote-api/utils';
import { api } from 'src/boot/api';
import { downloadBlob } from 'src/utils/download-text-file';

const reportFailure = (): void => {
  api.core.useNotifications().notify({
    message: I18N.ERROR,
    description: I18N.EXPORT_SYNC_CONFLICT,
    level: 'warning',
  });
};

const native = nativeMobileOnly(() => true, false);

const exportSnapshot = async (store: ConflictStore, id: string, side: ConflictSide) => {
  const record = await store.read(id);
  const bytes = record[side];
  const current = await api.core.useSync().getConflictStore();
  if (current?.binding !== store.binding || !bytes) return reportFailure();
  const name = fileBaseName(record.manifest.path)
    .replace(/[^\p{L}\p{N}._-]/gu, '_')
    .slice(0, 48);
  const filename = `${name}-${id.slice(0, 8)}-${side}.orgnote-conflict`;
  const file = new File([new Uint8Array(bytes)], filename, { type: 'application/octet-stream' });
  if (!native()) return downloadBlob(filename, file);
  const share = { files: [file] };
  if (!navigator.canShare?.(share)) return reportFailure();
  await navigator.share(share);
};

const chooseSnapshot = async (store: ConflictStore) => {
  const entries = await store.list();
  const candidates = entries.flatMap((entry) =>
    (['local', 'remote'] as const)
      .filter((side) => typeof entry[side] !== 'string')
      .map((side) => ({
        title: entry.path,
        description: side === 'local' ? I18N.SYNC_LOCAL_SNAPSHOT : I18N.SYNC_REMOTE_SNAPSHOT,
        data: entry.id,
        commandHandler: async () => {
          const result = await to(exportSnapshot)(store, entry.id, side);
          if (result.isErr()) reportFailure();
        },
      })),
  );
  if (!candidates.length)
    return api.core.useNotifications().notify({ message: I18N.NO_SYNC_SNAPSHOTS, level: 'info' });
  await api.core.useCompletion().open<string>({
    placeholder: I18N.EXPORT_SYNC_CONFLICT,
    itemsGetter: (filter) => ({ result: candidates.filter((item) => item.title.includes(filter)) }),
  });
};

export const exportSyncConflict = async (): Promise<void> => {
  const store = await to(api.core.useSync().getConflictStore)();
  if (store.isErr() || !store.value) return reportFailure();
  const result = await to(chooseSnapshot)(store.value);
  if (result.isErr()) reportFailure();
};
