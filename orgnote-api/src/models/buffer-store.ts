import type { ComputedRef, Ref } from 'vue';
import type { StoreDefinition } from './store';
import type { Buffer } from './buffer';

export class ErrorBufferNotSaved extends Error {
  constructor() {
    super('Unsaved changes could not be saved');
    this.name = 'ErrorBufferNotSaved';
  }
}

export type BufferRenameRejection =
  | 'ambiguous-buffer'
  | 'buffer-busy'
  | 'buffer-changed'
  | 'encryption-change'
  | 'read-only-target'
  | 'superseded';

export class ErrorBufferRenameRejected extends Error {
  constructor(public readonly reason: BufferRenameRejection) {
    super(`Rename rejected: ${reason}`);
    this.name = 'ErrorBufferRenameRejected';
  }
}

export interface RenameFileOptions {
  // The open buffer the caller expects at the source path; the rename is rejected if it changed.
  expectedBuffer?: Buffer;
  sessionId?: number;
  // Runs under both path locks right before the move: false cancels silently, a throw fails the rename.
  beforeMove?: () => Promise<boolean>;
}

export interface BufferStore {
  buffers: Ref<Map<string, Buffer>>;

  allBuffers: ComputedRef<Buffer[]>;

  getOrCreateBuffer: (uri: string) => Promise<Buffer>;
  releaseBuffer: (uri: string) => void;
  closeBuffer: (uri: string, force?: boolean) => Promise<boolean>;
  getBufferByUri: (uri: string) => Buffer | undefined;
  getFileBuffers: (path: string) => Buffer[];
  saveAllBuffers: () => Promise<void>;
  // Saves pending edits, renames without overwriting and moves the open buffer and its tabs to the new path.
  renameFile: (path: string, newPath: string, options?: RenameFileOptions) => Promise<void>;
  cleanup: () => void;
}

export type BufferStoreDefinition = StoreDefinition<BufferStore>;
