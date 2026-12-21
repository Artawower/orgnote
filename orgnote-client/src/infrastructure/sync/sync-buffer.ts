import { buildBufferUri, type Buffer, type BufferStore } from 'orgnote-api';

export const matchesBufferOriginal = (buffer: Buffer, content: Uint8Array): boolean => {
  const original = buffer.metadata.originalRawContent;
  return (
    original instanceof Uint8Array &&
    original.length === content.length &&
    content.every((byte, index) => byte === original[index])
  );
};

export const isBufferDirty = (buffer: Buffer): boolean =>
  buffer.metadata.originalRawContent === undefined
    ? buffer.rawContent.length > 0
    : !matchesBufferOriginal(buffer, buffer.rawContent);

export const isDirtySyncFile = (
  buffers: Pick<BufferStore, 'getBufferByUri'>,
  path: string,
): boolean => {
  const buffer = buffers.getBufferByUri(buildBufferUri('file', path));
  if (!buffer) return false;
  return buffer.isSaving || buffer.isLoading || !matchesBufferOriginal(buffer, buffer.rawContent);
};
