import { test, expect } from 'vitest';
import { createPlan } from '../plan';
import type { LocalFile, RemoteFile, SyncStateData } from '../types';

const emptyState: SyncStateData = { files: {} };
const serverTime = '2024-01-01T00:00:00Z';
const LOWERCASE_HASH = 'a'.repeat(64);
const UPPERCASE_HASH = LOWERCASE_HASH.toUpperCase();

test('new local file → upload', () => {
  const localFiles: LocalFile[] = [{ path: 'a.org', mtime: 1000, size: 100 }];

  const plan = createPlan({
    localFiles,
    deletedLocally: [],
    remoteFiles: [],
    stateData: emptyState,
    serverTime,
  });

  expect(plan.toUpload).toHaveLength(1);
  expect(plan.toUpload[0].path).toBe('a.org');
});

test.each([
  ['/.orgnote/config.toml', LOWERCASE_HASH],
  ['/same.org', LOWERCASE_HASH],
  ['/uppercase.org', UPPERCASE_HASH],
])(
  'matching local and remote content without state → download %s',
  (path, remoteHash) => {
    const localFiles: LocalFile[] = [
      { path, mtime: 1000, size: 100, contentHash: LOWERCASE_HASH },
    ];
    const remoteFiles: RemoteFile[] = [
      {
        path,
        version: 8,
        deleted: false,
        updatedAt: '',
        contentHash: remoteHash,
      },
    ];

    const plan = createPlan({
      localFiles,
      deletedLocally: [],
      remoteFiles,
      stateData: emptyState,
      serverTime,
    });

    expect(plan.toUpload).toHaveLength(0);
    expect(plan.toDownload).toEqual([
      { ...remoteFiles[0], localHash: LOWERCASE_HASH },
    ]);
  }
);

test('different local and remote content without state → upload local', () => {
  const path = '/.orgnote/config.toml';
  const localFiles: LocalFile[] = [
    { path, mtime: 1000, size: 100, contentHash: 'local-hash' },
  ];
  const remoteFiles: RemoteFile[] = [
    {
      path,
      version: 8,
      deleted: false,
      updatedAt: '',
      contentHash: 'remote-hash',
    },
  ];

  const plan = createPlan({
    localFiles,
    deletedLocally: [],
    remoteFiles,
    stateData: emptyState,
    serverTime,
  });

  expect(plan.toUpload).toEqual([{ ...localFiles[0], expectedVersion: 0 }]);
  expect(plan.toDownload).toHaveLength(0);
});

test('new remote file → download', () => {
  const remoteFiles: RemoteFile[] = [
    { path: 'b.org', version: 1, deleted: false, updatedAt: '' },
  ];

  const plan = createPlan({
    localFiles: [],
    deletedLocally: [],
    remoteFiles,
    stateData: emptyState,
    serverTime,
  });

  expect(plan.toDownload).toHaveLength(1);
  expect(plan.toDownload[0].path).toBe('b.org');
});

test('unchanged file → skip', () => {
  const localFiles: LocalFile[] = [{ path: 'c.org', mtime: 1000, size: 100 }];
  const remoteFiles: RemoteFile[] = [
    { path: 'c.org', version: 1, deleted: false, updatedAt: '' },
  ];
  const stateData: SyncStateData = {
    files: {
      'c.org': { mtime: 1000, size: 100, version: 1, status: 'synced' },
    },
  };

  const plan = createPlan({
    localFiles,
    deletedLocally: [],
    remoteFiles,
    stateData,
    serverTime,
  });

  expect(plan.toUpload).toHaveLength(0);
  expect(plan.toDownload).toHaveLength(0);
  expect(plan.unchangedPaths).toEqual(['c.org']);
});

test('local changed → upload', () => {
  const localFiles: LocalFile[] = [{ path: 'd.org', mtime: 2000, size: 100 }];
  const remoteFiles: RemoteFile[] = [
    { path: 'd.org', version: 1, deleted: false, updatedAt: '' },
  ];
  const stateData: SyncStateData = {
    files: {
      'd.org': { mtime: 1000, size: 100, version: 1, status: 'synced' },
    },
  };

  const plan = createPlan({
    localFiles,
    deletedLocally: [],
    remoteFiles,
    stateData,
    serverTime,
  });

  expect(plan.toUpload).toHaveLength(1);
});

test('remote changed → download', () => {
  const localFiles: LocalFile[] = [{ path: 'e.org', mtime: 1000, size: 100 }];
  const remoteFiles: RemoteFile[] = [
    { path: 'e.org', version: 2, deleted: false, updatedAt: '' },
  ];
  const stateData: SyncStateData = {
    files: {
      'e.org': { mtime: 1000, size: 100, version: 1, status: 'synced' },
    },
  };

  const plan = createPlan({
    localFiles,
    deletedLocally: [],
    remoteFiles,
    stateData,
    serverTime,
  });

  expect(plan.toDownload).toHaveLength(1);
});

test('both changed → upload (conflict handled by server)', () => {
  const localFiles: LocalFile[] = [{ path: 'f.org', mtime: 3000, size: 100 }];
  const remoteFiles: RemoteFile[] = [
    {
      path: 'f.org',
      version: 2,
      deleted: false,
      updatedAt: '1970-01-01T00:00:02.000Z',
    },
  ];
  const stateData: SyncStateData = {
    files: {
      'f.org': { mtime: 1000, size: 100, version: 1, status: 'synced' },
    },
  };

  const plan = createPlan({
    localFiles,
    deletedLocally: [],
    remoteFiles,
    stateData,
    serverTime,
  });

  expect(plan.toUpload).toHaveLength(1);
  expect(plan.toDownload).toHaveLength(0);
});

test('deleted locally → delete remote', () => {
  const deletedLocally = ['g.org'];
  const stateData: SyncStateData = {
    files: {
      'g.org': { mtime: 1000, size: 100, version: 1, status: 'synced' },
    },
  };

  const plan = createPlan({
    localFiles: [],
    deletedLocally,
    remoteFiles: [],
    stateData,
    serverTime,
  });

  expect(plan.toDeleteRemote).toEqual([{ path: 'g.org', version: 1 }]);
});

test('deleted remotely → delete local', () => {
  const localFiles: LocalFile[] = [
    { path: 'h.org', contentHash: LOWERCASE_HASH, mtime: 1000, size: 100 },
  ];
  const remoteFiles: RemoteFile[] = [
    { path: 'h.org', version: 2, deleted: true, updatedAt: '' },
  ];
  const stateData: SyncStateData = {
    files: {
      'h.org': {
        contentHash: LOWERCASE_HASH,
        mtime: 1000,
        size: 100,
        version: 1,
        status: 'synced',
      },
    },
  };

  const plan = createPlan({
    localFiles,
    deletedLocally: [],
    remoteFiles,
    stateData,
    serverTime,
  });

  expect(plan.toDeleteLocal).toEqual([
    { path: 'h.org', version: 2, localHash: LOWERCASE_HASH },
  ]);
});

test('deleted locally but modified remotely → download', () => {
  const deletedLocally = ['i.org'];
  const remoteFiles: RemoteFile[] = [
    { path: 'i.org', version: 2, deleted: false, updatedAt: '' },
  ];
  const stateData: SyncStateData = {
    files: {
      'i.org': { mtime: 1000, size: 100, version: 1, status: 'synced' },
    },
  };

  const plan = createPlan({
    localFiles: [],
    deletedLocally,
    remoteFiles,
    stateData,
    serverTime,
  });

  expect(plan.toDownload).toHaveLength(1);
  expect(plan.toDeleteRemote).toHaveLength(0);
});

test('createPlan preserves local edits against a remote tombstone', () => {
  const localFiles: LocalFile[] = [{ path: 'j.org', mtime: 3000, size: 100 }];
  const remoteFiles: RemoteFile[] = [
    {
      path: 'j.org',
      version: 2,
      deleted: true,
      updatedAt: '1970-01-01T00:00:02.000Z',
    },
  ];
  const stateData: SyncStateData = {
    files: {
      'j.org': { mtime: 1000, size: 100, version: 1, status: 'synced' },
    },
  };

  const plan = createPlan({
    localFiles,
    deletedLocally: [],
    remoteFiles,
    stateData,
    serverTime,
  });

  expect(plan.toDownload[0].intent).toBe('edit-delete');
  expect(plan.toUpload).toHaveLength(0);
  expect(plan.toDeleteLocal).toHaveLength(0);
});

test('createPlan does not infer edits from error status', () => {
  const localFiles: LocalFile[] = [{ path: 'k.org', mtime: 1000, size: 100 }];
  const stateData: SyncStateData = {
    files: {
      'k.org': {
        mtime: 1000,
        size: 100,
        version: 1,
        status: 'error',
        errorMessage: 'some error',
      },
    },
  };

  const plan = createPlan({
    localFiles,
    deletedLocally: [],
    remoteFiles: [],
    stateData,
    serverTime,
  });

  expect(plan.toUpload).toHaveLength(0);
});

test('mtime changed but same contentHash → skip upload', () => {
  const localFiles: LocalFile[] = [
    { path: 'l.org', mtime: 2000, size: 100, contentHash: 'same-hash' },
  ];
  const stateData: SyncStateData = {
    files: {
      'l.org': {
        mtime: 1000,
        size: 100,
        version: 1,
        status: 'synced',
        contentHash: 'same-hash',
      },
    },
  };

  const plan = createPlan({
    localFiles,
    deletedLocally: [],
    remoteFiles: [],
    stateData,
    serverTime,
  });

  expect(plan.toUpload).toHaveLength(0);
});

test('mtime same but different contentHash → upload', () => {
  const localFiles: LocalFile[] = [
    { path: 'm.org', mtime: 1000, size: 100, contentHash: 'new-hash' },
  ];
  const stateData: SyncStateData = {
    files: {
      'm.org': {
        mtime: 1000,
        size: 100,
        version: 1,
        status: 'synced',
        contentHash: 'old-hash',
      },
    },
  };

  const plan = createPlan({
    localFiles,
    deletedLocally: [],
    remoteFiles: [],
    stateData,
    serverTime,
  });

  expect(plan.toUpload).toHaveLength(1);
  expect(plan.toUpload[0].path).toBe('m.org');
});

test('both hashes missing → fallback to mtime', () => {
  const localFiles: LocalFile[] = [{ path: 'n.org', mtime: 2000, size: 100 }];
  const stateData: SyncStateData = {
    files: {
      'n.org': {
        mtime: 1000,
        size: 100,
        version: 1,
        status: 'synced',
      },
    },
  };

  const plan = createPlan({
    localFiles,
    deletedLocally: [],
    remoteFiles: [],
    stateData,
    serverTime,
  });

  expect(plan.toUpload).toHaveLength(1);
  expect(plan.toUpload[0].path).toBe('n.org');
});

test('local hash present and stored hash absent → fallback to mtime', () => {
  const localFiles: LocalFile[] = [
    { path: 'o.org', mtime: 1000, size: 100, contentHash: 'new-hash' },
  ];
  const stateData: SyncStateData = {
    files: {
      'o.org': {
        mtime: 1000,
        size: 100,
        version: 1,
        status: 'synced',
      },
    },
  };

  const plan = createPlan({
    localFiles,
    deletedLocally: [],
    remoteFiles: [],
    stateData,
    serverTime,
  });

  expect(plan.toUpload).toHaveLength(0);
});

test('local hash present, stored hash absent, different mtime → upload', () => {
  const localFiles: LocalFile[] = [
    { path: 'p.org', mtime: 2000, size: 100, contentHash: 'some-hash' },
  ];
  const stateData: SyncStateData = {
    files: {
      'p.org': {
        mtime: 1000,
        size: 100,
        version: 1,
        status: 'synced',
      },
    },
  };

  const plan = createPlan({
    localFiles,
    deletedLocally: [],
    remoteFiles: [],
    stateData,
    serverTime,
  });

  expect(plan.toUpload).toHaveLength(1);
  expect(plan.toUpload[0].path).toBe('p.org');
});

test('unchanged pending file retries the local upload', () => {
  const path = '/.orgnote/config.toml';
  const localFiles: LocalFile[] = [
    { path, mtime: 1000, size: 100, contentHash: 'local-hash' },
  ];
  const remoteFiles: RemoteFile[] = [
    { path, version: 8, deleted: false, updatedAt: '' },
  ];
  const stateData: SyncStateData = {
    files: {
      [path]: {
        mtime: 1000,
        size: 100,
        version: 7,
        status: 'pending',
        contentHash: 'local-hash',
      },
    },
  };

  const plan = createPlan({
    localFiles,
    deletedLocally: [],
    remoteFiles,
    stateData,
    serverTime,
  });

  expect(plan.toDownload).toHaveLength(0);
  expect(plan.toUpload).toHaveLength(1);
});

test('createPlan does not retry unresolved conflicts', () => {
  const path = '/.orgnote/config.toml';
  const localFiles: LocalFile[] = [
    { path, mtime: 1000, size: 100, contentHash: 'local-hash' },
  ];
  const remoteFiles: RemoteFile[] = [
    { path, version: 7, deleted: false, updatedAt: '' },
  ];
  const stateData: SyncStateData = {
    files: {
      [path]: {
        mtime: 1000,
        size: 100,
        version: 7,
        status: 'conflict',
        contentHash: 'local-hash',
      },
    },
  };

  const plan = createPlan({
    localFiles,
    deletedLocally: [],
    remoteFiles,
    stateData,
    serverTime,
  });

  expect(plan.toUpload).toHaveLength(0);
});

const path = '/note.org';
const local = { path, mtime: 1, size: 1, contentHash: 'a' };
const tracked = {
  mtime: 1,
  size: 1,
  status: 'synced',
  version: 1,
  contentHash: 'a',
} as const;
const tombstone = { path, version: 2, deleted: true, updatedAt: serverTime };
const observed = {
  serverTime,
  localFiles: [local],
  deletedLocally: [],
  remoteFiles: [tombstone],
  stateData: { files: { [path]: tracked } },
};

test('createPlan acknowledges both deletions once and recreates only against the acknowledged version', () => {
  const missing = { ...observed, localFiles: [], deletedLocally: [path] };
  const first = createPlan(missing);
  expect(first.toDeleteLocal).toEqual([{ path, version: 2 }]);
  expect(first.toDeleteRemote).toEqual([]);
  const deleted = {
    ...tracked,
    contentHash: undefined,
    version: 2,
    deleted: true,
  };
  const stateData = { files: { [path]: deleted } };
  for (const remoteFiles of [[], [tombstone]]) {
    const plan = createPlan({ ...missing, stateData, remoteFiles });
    expect(plan.toDeleteLocal).toEqual([]);
    expect(plan.toDeleteRemote).toEqual([]);
    const recreated = createPlan({ ...observed, stateData, remoteFiles });
    expect(recreated.toUpload).toEqual([{ ...local, expectedVersion: 2 }]);
  }
  const newer = createPlan({
    ...observed,
    stateData,
    remoteFiles: [{ ...tombstone, version: 3 }],
  });
  expect(newer.toUpload).toEqual([]);
  expect(newer.toDownload[0]).toMatchObject({
    intent: 'edit-delete',
    localHash: 'a',
  });
});

test('createPlan requires explicit local deletion evidence even when the delta repeats a live revision', () => {
  const remoteFiles = [
    { ...tombstone, version: 1, deleted: false, contentHash: 'a' },
  ];
  const plan = createPlan({ ...observed, localFiles: [], remoteFiles });
  expect(plan.toDeleteRemote).toEqual([]);
});

test('createPlan uses the tracked live version for missing deltas', () => {
  const unchanged = createPlan({ ...observed, remoteFiles: [] });
  expect(unchanged.unchangedPaths).toEqual([path]);
  const edited = { ...local, contentHash: 'b' };
  const plan = createPlan({
    ...observed,
    remoteFiles: [],
    localFiles: [edited],
  });
  expect(plan.toUpload).toEqual([{ ...edited, expectedVersion: 1 }]);
});

test('createPlan does not discard a local deletion after a lost first upload acknowledgement', () => {
  const attempt = {
    status: 'pending',
    mtime: 0,
    size: 0,
    attemptedHash: 'b',
  } as const;
  const plan = createPlan({
    ...observed,
    localFiles: [],
    deletedLocally: [path],
    stateData: { files: { [path]: attempt } },
    remoteFiles: [{ ...tombstone, deleted: false, contentHash: 'b' }],
  });
  expect(plan.toDownload[0]).toMatchObject({ intent: 'delete-edit' });
  expect(plan.toDeleteRemote).toEqual([]);
});

test('createPlan never uses an unconfirmed hash to delete local data', () => {
  const stateData: SyncStateData = {
    files: { [path]: { ...tracked, status: 'error' } },
  };
  const plan = createPlan({ ...observed, stateData });
  expect(plan.toDeleteLocal).toEqual([]);
  expect(plan.toDownload[0]).toMatchObject({ intent: 'edit-delete' });
});

test('createPlan quarantines conflicting revisions without advancing the path', () => {
  const live = { ...tombstone, deleted: false, contentHash: 'b' };
  for (const remoteFiles of [
    [tombstone, live],
    [{ ...live, version: 1 }],
    [{ ...live, version: 0 }],
  ]) {
    const plan = createPlan({ ...observed, remoteFiles });
    expect(plan).toMatchObject({
      blocked: [path],
      unchangedPaths: [],
      toDownload: [],
      toUpload: [],
      toDeleteLocal: [],
      toDeleteRemote: [],
    });
  }
});

test.each([true, false])(
  'createPlan quarantines a backwards revision (stored deleted: %s)',
  (deleted) => {
    const stateData = {
      files: { [path]: { ...tracked, version: 5, deleted } },
    };
    const remoteFiles = [{ ...tombstone, version: 1, deleted: false }];
    const other = { ...local, path: '/other.org' };
    for (const localFiles of [[other], [local, other]]) {
      const plan = createPlan({
        ...observed,
        localFiles,
        deletedLocally: [path],
        stateData,
        remoteFiles,
      });
      expect(plan).toMatchObject({
        blocked: [path],
        unchangedPaths: [],
        toDownload: [],
        toDeleteLocal: [],
        toDeleteRemote: [],
        toUpload: [{ ...other, expectedVersion: 0 }],
      });
    }
  }
);

test('createPlan never replaces different bytes based only on matching size and mtime', () => {
  const remoteFiles = [{ ...tombstone, deleted: false, contentHash: 'b' }];
  const stateData = {
    files: { [path]: { ...tracked, contentHash: undefined } },
  };
  const plan = createPlan({ ...observed, remoteFiles, stateData });
  expect(plan.toDownload).toEqual([]);
  expect(plan.toUpload).toEqual([{ ...local, expectedVersion: 1 }]);
});

test('createPlan blocks a missing confirmed version rather than inferring a new file', () => {
  const stateData = { files: { [path]: { ...tracked, version: undefined } } };
  const plan = createPlan({
    ...observed,
    stateData,
    remoteFiles: [],
    localFiles: [{ ...local, contentHash: 'b' }],
  });
  expect(plan.blocked).toEqual([path]);
  expect(plan.toUpload).toEqual([]);
});
