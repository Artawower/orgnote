import { OrgNoteEncryption } from './encryption';
import { StoreDefinition } from './store';
import { DiskFile } from './file-system';
import { Ref } from 'vue';

// No-overwrite guarantees cover operations through this store only, not other tabs or external writers.
export interface RenameOptions {
  overwrite?: boolean;
  sessionId?: number;
}

export interface CreateFileOptions {
  sessionId?: number;
}

export interface FileSystemStore {
  readFile: <T extends 'utf8' | 'binary'>(
    path: string | string[],
    encoding?: T
  ) => Promise<(T extends 'utf8' ? string : Uint8Array) | undefined>;
  writeFile(
    path: string | string[],
    content: string | Uint8Array,
    encryptionConfig?: OrgNoteEncryption
  ): Promise<void>;
  createFile(
    path: string | string[],
    content: string | Uint8Array,
    options?: CreateFileOptions
  ): Promise<void>;
  syncFile<T extends string | Uint8Array>(
    path: string | string[],
    content: T,
    time: number,
    encryptionConfig?: OrgNoteEncryption
  ): Promise<T | undefined>;
  updateFile(
    path: string | string[],
    transform: (content: Uint8Array) => Promise<Uint8Array | undefined>
  ): Promise<boolean>;
  rename(
    path: string | string[],
    newPath: string | string[],
    options?: RenameOptions
  ): Promise<void>;
  deleteFile(path: string | string[]): Promise<void>;
  removeAllFiles: () => Promise<void>;
  mkdir(path: string | string[]): Promise<void>;
  rmdir(path: string | string[]): Promise<void>;
  fileInfo(path: string | string[]): Promise<DiskFile | undefined>;
  readDir(path?: string | string[]): Promise<DiskFile[]>;
  copyFile(src: string | string[], dest: string | string[]): Promise<void>;
  dropFileSystem: () => Promise<void>;
  prettyVault: Ref<string>;
}

export type FileSystemStoreDefinition = StoreDefinition<FileSystemStore>;
