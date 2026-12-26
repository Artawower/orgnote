import type Dexie from 'dexie';
import { ConflictStorageError, verifyConflict, expiredConflict } from 'orgnote-api';
import type { ConflictRecord, ConflictStore, ConflictManifest } from 'orgnote-api';
import { withDexieRecovery } from '../repositories/dexie-retry';
import { migrator } from '../repositories/migrator';

const manifests = 'syncConflicts';
const snapshots = 'syncConflictSnapshots';
const schemaVersion = 4;

export const CONFLICT_STORES = [
  {
    storeName: manifests,
    migrations: migrator<ConflictManifest>()
      .v(schemaVersion)
      .indexes('[binding+id], binding')
      .build(),
  },
  {
    storeName: snapshots,
    migrations: migrator<ConflictRecord>()
      .v(schemaVersion)
      .indexes('[manifest.binding+manifest.id]')
      .build(),
  },
];

export const createConflictStore = (db: Dexie, binding: string): ConflictStore => {
  const index = db.table<ConflictManifest>(manifests);
  const records = db.table<ConflictRecord>(snapshots);
  const list = () =>
    db.transaction('rw', index, records, async () => {
      const entries = await index.where('binding').equals(binding).toArray();
      const expired = entries.filter(expiredConflict);
      if (!expired.length) return entries;
      const keys = expired.map(({ id }) => [binding, id]);
      await records.bulkDelete(keys);
      await index.bulkDelete(keys);
      return entries.filter((entry) => !expired.includes(entry));
    });
  const close = async (id: string) => {
    const changed = await index.update([binding, id], {
      status: 'resolved',
      resolvedAt: Date.now(),
    });
    if (!changed) throw new ConflictStorageError();
  };
  const read = async (id: string) => {
    const record = await records.get([binding, id]);
    const manifest = await index.get([binding, id]);
    if (!record || !manifest) throw new ConflictStorageError();
    record.manifest = manifest;
    return verifyConflict(record, binding, id);
  };
  const pin = async (record: ConflictRecord) => {
    const { id } = record.manifest;
    await verifyConflict(record, binding, id);
    await db.transaction('rw', index, records, async () => {
      const saved = await index.get([binding, id]);
      if (saved && (record.manifest.replica || (!saved.replica && saved.status === 'open'))) return;
      if (!saved) await records.add(record);
      await index.put(record.manifest);
    });
    await read(id);
  };
  return withDexieRecovery(db, { binding, list, read, pin, close });
};
