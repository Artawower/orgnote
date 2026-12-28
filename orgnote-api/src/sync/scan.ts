import { SyncScanError } from './scan-error';
import type { FileSystem, DiskFile } from '../models/file-system';
import type { LocalFile, SyncStateData } from './types';
import { toAbsolutePath, toRelativePath } from '../utils/to-absolute-path';
import picomatch from 'picomatch';
import { limitConcurrency } from '../utils/limit-concurrency';
import { isSyncConflictPath } from './conflict-path';

const DEFAULT_IGNORE_PATTERNS = [
  '.git',
  '.jj',
  '.hg',
  '.svn',
  '.DS_Store',
  'node_modules',
  '.sync-state',
  '*.sync-stage-*',
  '*.sync-prior-*',
  '.Trash',
  '.orgnote/extensions/**',
  '.#*',
  '#*#',
  '*~',
];

type IgnoreMatcher = (input: string) => boolean;
type ShouldIgnorePath = (path: string) => boolean;

// Patterns stay raw (normalising would change bracket classes); paths are tried in every spelling.
const spellings = (text: string): string[] => [
  ...new Set([text, text.normalize('NFC'), text.normalize('NFD')]),
];

const compileMatchers = (patterns: string[]): IgnoreMatcher[] =>
  patterns.map((pattern) => picomatch(pattern, { dot: true }));

export const createSyncPathIgnore = (
  ignorePatterns: string[] = []
): ShouldIgnorePath => {
  const matchers = compileMatchers([
    ...DEFAULT_IGNORE_PATTERNS,
    ...ignorePatterns,
  ]);

  return (path: string): boolean =>
    isSyncConflictPath(path) ||
    spellings(toRelativePath(path)).some((spelling) =>
      shouldIgnore(spelling, matchers)
    );
};

const syncPathParts = (path: string): string[] =>
  toRelativePath(path).split('/');

const invalidPart = (part: string): boolean =>
  !part || part === '.' || part === '..' || /[\\:\0]/.test(part);

const pathKey = (path: string): string =>
  toAbsolutePath(path).normalize().toLowerCase();

interface PathGroup {
  identity: string;
  paths: string[];
}

const createPathIndex = (directories: string[], blocked: Set<string>) => {
  const groups = new Map<string, PathGroup>();
  const ambiguous = new Set([...blocked].map(pathKey));
  directories.forEach((path) =>
    groups.set(pathKey(path), { identity: `${path}/`, paths: [] })
  );

  return (prefix: string, identity: string, path: string): void => {
    const key = pathKey(prefix);
    if (ambiguous.has(key)) {
      blocked.add(path);
      return;
    }
    const group = groups.get(key) ?? { identity, paths: [] };
    if (group.identity !== identity) {
      ambiguous.add(key);
      group.paths.forEach((previous) => blocked.add(previous));
      blocked.add(path);
      return;
    }
    group.paths.push(path);
    groups.set(key, group);
  };
};

export const quarantinePaths = (
  paths: string[],
  directories: string[],
  blocked: Set<string>
): void => {
  const register = createPathIndex(directories, blocked);
  paths.forEach((path) => {
    const parts = syncPathParts(path);
    if (parts.some(invalidPart)) {
      blocked.add(path);
      return;
    }
    let prefix = '';
    parts.forEach((part, index) => {
      prefix += `/${part}`;
      const identity = index === parts.length - 1 ? path : `${prefix}/`;
      register(prefix, identity, path);
    });
  });
};

const DIRECTORY_CONCURRENCY = 8;
const SCAN_BATCH_SIZE = 512;

interface ScanContext {
  fs: FileSystem;
  limit: ReturnType<typeof limitConcurrency>;
  selected?: Set<string>;
  ignore: ShouldIgnorePath;
  blocked: Set<string>;
  directories: string[];
  scanned: number;
}

const safeEntries = async (
  context: ScanContext,
  entries: DiskFile[],
  dirPath: string
): Promise<DiskFile[]> => {
  const { blocked, selected } = context;
  const candidates: DiskFile[] = [];
  const known = new Map<string, string>();
  const parent = toRelativePath(dirPath).replace(/\/$/, '');
  for (const entry of entries) {
    if (++context.scanned >= SCAN_BATCH_SIZE) {
      context.scanned = 0;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    if (context.ignore(entry.path)) continue;
    const path = toAbsolutePath(entry.path);
    const parts = syncPathParts(path);
    if (parts.slice(0, -1).join('/') !== parent)
      throw new SyncScanError('invalidPath');
    const key = pathKey(path);
    const previous = known.get(key);
    if (previous) blocked.add(previous);
    if (previous || parts.some(invalidPart)) blocked.add(path);
    known.set(key, path);
    if (!selected || selected.has(path)) candidates.push(entry);
  }
  return candidates.filter((entry) => !blocked.has(toAbsolutePath(entry.path)));
};

export async function scanLocalFiles(
  fs: FileSystem,
  rootPath: string,
  ignorePatterns: string[] = []
): Promise<LocalFile[]> {
  const { files, blocked } = await scanSyncTree(fs, rootPath, {
    ignorePatterns,
  });
  if (blocked.size) throw new SyncScanError('ambiguousPaths');
  return files;
}

export async function scanSyncTree(
  fs: FileSystem,
  rootPath: string,
  options: { ignorePatterns?: string[]; selected?: Set<string> } = {}
) {
  const context: ScanContext = {
    fs,
    ignore: createSyncPathIgnore(options.ignorePatterns),
    selected: options.selected,
    blocked: new Set(),
    directories: [],
    scanned: 0,
    limit: limitConcurrency(DIRECTORY_CONCURRENCY),
  };
  const files = await scanDir(context, rootPath);
  return { files, blocked: context.blocked, directories: context.directories };
}

async function scanDir(
  context: ScanContext,
  dirPath: string
): Promise<LocalFile[]> {
  const entries = await context.limit(() => context.fs.readDir(dirPath));
  const children = await safeEntries(context, entries, dirPath);
  const nested = await Promise.all(
    children.map((entry) => processEntry(context, entry))
  );
  return nested.flat();
}

async function processEntry(
  context: ScanContext,
  entry: DiskFile
): Promise<LocalFile[]> {
  if (entry.isBrokenLink) throw new SyncScanError('brokenLink');
  if (entry.type !== 'directory') return [toLocalFile(entry)];
  context.directories.push(toAbsolutePath(entry.path));
  return scanDir(context, entry.path);
}

const toLocalFile = (entry: DiskFile): LocalFile => ({
  path: toAbsolutePath(entry.path),
  mtime: entry.mtime,
  size: entry.size,
});

const toMatchCandidates = (relativePath: string): string[] => {
  const segments = relativePath.split('/');
  const ancestorPaths = segments.map((_, index) =>
    segments.slice(0, index + 1).join('/')
  );
  return [...segments, ...ancestorPaths];
};

const shouldIgnore = (
  relativePath: string,
  matchers: IgnoreMatcher[]
): boolean => {
  const candidates = toMatchCandidates(relativePath);
  return matchers.some((match) =>
    candidates.some((candidate) => match(candidate))
  );
};

export const findDeletedLocally = (
  localFiles: LocalFile[],
  stateData: SyncStateData,
  shouldIgnorePath: ShouldIgnorePath = () => false
): string[] => {
  const localPaths = new Set(localFiles.map((file) => file.path));
  return Object.keys(stateData.files).filter(
    (path) => !localPaths.has(path) && !shouldIgnorePath(path)
  );
};
