import { expect, test } from 'vitest';
import { uint8ArrayToText } from '../../../utils/binary';
import { tryMergeConflict } from '../conflict';
import { bytes, configPath, createContext, hash, path } from './fixtures';

const base = 'first\nmiddle\nlast';
const local = 'FIRST\nmiddle\nlast';
const remote = bytes('first\nmiddle\nLAST');

const prepare = async (name = path, original = base, edit = local) => {
  const ctx = createContext();
  await ctx.track(original, name);
  const file = { ...(await ctx.save(edit, 1, name)), content: bytes(edit) };
  return { ctx, file };
};

test('tryMergeConflict merges independent config changes without modifying disk', async () => {
  const config = '[network]\napiUrl = "old"\n';
  const { ctx, file } = await prepare(
    configPath,
    config,
    config.replace('old', 'correct')
  );
  const other = bytes(`${config}\n[synchronization]\ntype = "api"\n`);
  const result = await tryMergeConflict(file, other, ctx);
  expect(uint8ArrayToText(result!)).toContain('"correct"');
  expect(uint8ArrayToText(result!)).toContain('"api"');
  expect(ctx.fs.writeFile).not.toHaveBeenCalled();
});

test('tryMergeConflict refuses binary files even with a trusted base', async () => {
  const { ctx, file } = await prepare('/image.png');
  expect(await tryMergeConflict(file, remote, ctx)).toBeUndefined();
});

test('tryMergeConflict refuses a base with mismatched path, stored hash or bytes', async () => {
  const { ctx, file } = await prepare();
  const entry = await ctx.baseStore.get(path);
  const mismatches = [
    { path: '/other.org' },
    { contentHash: await hash('different'), content: bytes('different') },
    { content: bytes('first\nwrong\nlast') },
  ];
  for (const mismatch of mismatches) {
    await ctx.baseStore.set(path, { ...entry!, ...mismatch });
    expect(await tryMergeConflict(file, remote, ctx)).toBeUndefined();
  }
});

test('tryMergeConflict fetches only a known missing base from the pinned generation', async () => {
  const { ctx, file } = await prepare();
  ctx.state.pinGeneration('current');
  await ctx.baseStore.remove(path);
  const stored = (await ctx.state.getFile(path))!;
  const requests: string[] = [];
  const executor = {
    ...ctx.executor,
    fetchRevision: async () => {
      requests.push('read');
      return bytes(base);
    },
  };
  const merge = () => tryMergeConflict(file, remote, { ...ctx, executor });
  for (const baseGeneration of [undefined, 'previous']) {
    await ctx.state.setFile(path, { ...stored, baseGeneration });
    expect(await merge()).toBeUndefined();
  }
  expect(requests).toHaveLength(0);
  await ctx.state.setFile(path, { ...stored, baseGeneration: 'current' });
  expect(await merge()).toEqual(bytes('FIRST\nmiddle\nLAST'));
  expect(requests).toHaveLength(1);
  executor.fetchRevision = async () => bytes('wrong');
  expect(await merge()).toBeUndefined();
});

test('tryMergeConflict preserves verified pre-upgrade cached bases but not mismatched generations', async () => {
  const { ctx, file } = await prepare();
  ctx.state.pinGeneration('generation');
  expect(await tryMergeConflict(file, remote, ctx)).toEqual(
    bytes('FIRST\nmiddle\nLAST')
  );
  const stored = (await ctx.state.getFile(path))!;
  await ctx.state.setFile(path, { ...stored, baseGeneration: 'other' });
  expect(await tryMergeConflict(file, remote, ctx)).toBeUndefined();
});
