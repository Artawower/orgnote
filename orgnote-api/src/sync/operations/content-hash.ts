import { to } from '../../utils/to-error';
import { ErrorFileNotFound, type FileSystem } from '../../models/file-system';
import { hashContent } from '../utils/content-hash';

export const resolveContentHash = async (
  fs: FileSystem,
  path: string,
  preferredHash?: string
): Promise<string | undefined> => {
  if (preferredHash !== undefined) {
    return preferredHash;
  }

  const result = await to(() => fs.readFile(path, 'binary'))();
  if (result.isOk()) return hashContent(result.value);
  if (result.error instanceof ErrorFileNotFound) return undefined;
  throw result.error;
};
