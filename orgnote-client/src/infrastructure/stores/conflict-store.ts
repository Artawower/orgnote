import type Dexie from 'dexie';
import { ConflictStorageError, verifyConflict } from 'orgnote-api';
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
  const list = () => index.where('binding').equals(binding).toArray();
  const read = async (id: string) => {
    const record = await records.get([binding, id]);
    if (!record) throw new ConflictStorageError();
    return verifyConflict(record, binding, id);
  };
  const pin = async (record: ConflictRecord) => {
    const { id } = record.manifest;
    await verifyConflict(record, binding, id);
    await db.transaction('rw', index, records, async () => {
      if (await index.get([binding, id])) return;
      await records.add(record);
      await index.add(record.manifest);
    });
    await read(id);
  };
  return withDexieRecovery(db, { binding, list, read, pin });
};
