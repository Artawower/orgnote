import { quarantinePaths } from './scan';
import type {
  LocalFile,
  RemoteFile,
  SyncedFile,
  SyncPlan,
  SyncStateData,
} from './types';

export interface CreatePlanParams {
  localFiles: LocalFile[];
  deletedLocally: string[];
  remoteFiles: RemoteFile[];
  stateData: SyncStateData;
  serverTime: string;
  blocked?: Set<string>;
  directories?: string[];
}

interface Observation {
  path: string;
  local?: LocalFile;
  remote?: RemoteFile;
  stored?: SyncedFile;
}

const emptyPlan = (serverTime: string): SyncPlan => ({
  toUpload: [],
  toDownload: [],
  toDeleteLocal: [],
  toDeleteRemote: [],
  unchangedPaths: [],
  serverTime,
});

export const createPlan = (input: CreatePlanParams): SyncPlan => {
  const plan = emptyPlan(input.serverTime);
  const local = new Map(input.localFiles.map((file) => [file.path, file]));
  const blocked = new Set(input.blocked);
  const remote = latestRevisions(input, blocked);
  const deleted = new Set(input.deletedLocally);
  const paths = new Set([...local.keys(), ...deleted, ...remote.keys()]);
  const active = [...paths].filter((path) => {
    const stored = input.stateData.files[path];
    const latest = remote.get(path);
    return (
      local.has(path) ||
      !stored?.deleted ||
      (latest && (!latest.deleted || latest.version !== stored.version))
    );
  });
  quarantinePaths(active, input.directories ?? [], blocked);
  paths.forEach((path) => {
    if (blocked.has(path)) return;
    const stored = input.stateData.files[path];
    if (stored && !local.has(path) && !deleted.has(path)) return;
    const observation = {
      path,
      local: local.get(path),
      remote: remote.get(path),
      stored,
    };
    if (!validStoredVersion(stored)) blocked.add(path);
    else decide(observation, plan);
  });
  if (blocked.size) plan.blocked = [...blocked];
  return plan;
};

const sameHash = (a?: string, b?: string): boolean =>
  Boolean(a && b && a.toLowerCase() === b.toLowerCase());

const validRevision = (
  file: RemoteFile,
  known?: RemoteFile | SyncedFile
): boolean => {
  if (!Number.isSafeInteger(file.version) || file.version <= 0) return false;
  if (!known || file.version > (known.version ?? 0)) return true;
  if (file.version !== known.version) return false;
  if (file.deleted !== Boolean(known.deleted)) return false;
  return (
    file.deleted ||
    !file.contentHash ||
    !known.contentHash ||
    sameHash(file.contentHash, known.contentHash)
  );
};

const latestRevisions = (
  input: CreatePlanParams,
  blocked: Set<string>
): Map<string, RemoteFile> => {
  return input.remoteFiles.reduce((remote, file) => {
    const previous = remote.get(file.path);
    const stored = input.stateData.files[file.path];
    const consistent =
      stored?.status === 'synced'
        ? validRevision(file, stored)
        : file.version >= (stored?.version ?? 0);
    if (!consistent || !validRevision(file, previous)) blocked.add(file.path);
    if (!previous || previous.version < file.version)
      remote.set(file.path, file);
    return remote;
  }, new Map<string, RemoteFile>());
};

const changed = (local: LocalFile, stored?: SyncedFile): boolean => {
  if (!stored || stored.deleted || stored.status === 'pending') return true;
  if (local.contentHash && stored.contentHash)
    return !sameHash(local.contentHash, stored.contentHash);
  return local.size !== stored.size || local.mtime !== stored.mtime;
};

export const confirmedLive = (stored?: SyncedFile): boolean =>
  stored?.status === 'synced' &&
  !!stored.version &&
  !stored.deleted &&
  !stored.attemptedHash;

const validStoredVersion = (stored?: SyncedFile): boolean => {
  const version = stored?.version ?? 0;
  if (!Number.isSafeInteger(version) || version < 0) return false;
  return version > 0 || (!stored?.deleted && stored?.status !== 'synced');
};

const decide = (observation: Observation, plan: SyncPlan): void => {
  const { path, local, remote, stored } = observation;
  if (stored?.status === 'conflict') return;
  const version = stored?.version ?? 0;
  if (!local) return decideMissing(observation, plan);
  if (remote?.deleted && !(stored?.deleted && remote.version === version)) {
    return decideTombstone(observation, plan);
  }
  const download =
    remote && !remote.deleted && planDownload(local, remote, stored);
  if (download) {
    plan.toDownload.push(download);
    return;
  }
  if (changed(local, stored) || (remote && remote.version > version)) {
    plan.toUpload.push({ ...local, expectedVersion: version });
    return;
  }
  plan.unchangedPaths.push(path);
};

const planDownload = (
  local: LocalFile,
  remote: RemoteFile,
  stored?: SyncedFile
): RemoteFile | undefined => {
  const localHash = local.contentHash;
  const newer = remote.version > (stored?.version ?? 0);
  if (!newer && confirmedLive(stored) && stored?.contentHash) return;
  if (sameHash(localHash, remote.contentHash)) return { ...remote, localHash };
  if (!newer) return;
  if (sameHash(stored?.attemptedHash, remote.contentHash))
    return { ...remote, localHash, intent: 'recover' };
  if (!confirmedLive(stored)) return;
  const unchanged = localHash
    ? sameHash(localHash, stored?.contentHash)
    : !changed(local, stored);
  if (unchanged) return { ...remote, localHash };
};

const decideTombstone = (
  { local, remote, stored }: Observation,
  plan: SyncPlan
): void => {
  if (!local || !remote) return;
  const localHash = local.contentHash;
  if (confirmedLive(stored) && sameHash(localHash, stored?.contentHash)) {
    plan.toDeleteLocal.push({
      path: local.path,
      version: remote.version,
      localHash,
    });
    return;
  }
  plan.toDownload.push({ ...remote, localHash, intent: 'edit-delete' });
};

const decideMissing = (
  { path, remote, stored }: Observation,
  plan: SyncPlan
): void => {
  const version = stored?.version ?? 0;
  if (remote?.deleted && stored && remote.version > version) {
    plan.toDeleteLocal.push({ path, version: remote.version });
    return;
  }
  if (
    remote &&
    !remote.deleted &&
    !stored?.attemptedHash &&
    (!version || stored?.deleted)
  ) {
    plan.toDownload.push(remote);
    return;
  }
  if (
    remote &&
    !remote.deleted &&
    (remote.version !== version || stored?.attemptedHash)
  ) {
    plan.toDownload.push({ ...remote, intent: 'delete-edit' });
    return;
  }
  if (!remote?.deleted && confirmedLive(stored)) {
    plan.toDeleteRemote.push({ path, version });
    return;
  }
  if (stored?.deleted) plan.unchangedPaths.push(path);
};
