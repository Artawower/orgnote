import { expect, test } from 'vitest';
import { planTitleRename } from './rename-plan';

test('planTitleRename renames to the title in the same folder', () => {
  expect(planTitleRename('/projects/Untitled 2.org', 'Architecture')).toEqual({
    kind: 'rename',
    target: '/projects/Architecture.org',
  });
});

test('planTitleRename keeps the encrypted extension', () => {
  expect(planTitleRename('/notes/Untitled.org.gpg', 'Secret plan')).toEqual({
    kind: 'rename',
    target: '/notes/Secret plan.org.gpg',
  });
});

test('planTitleRename works for notes in the vault root and relative paths', () => {
  expect(planTitleRename('Untitled.org', 'Plan')).toEqual({ kind: 'rename', target: '/Plan.org' });
});

test('planTitleRename sanitizes characters that cannot be in file names', () => {
  expect(planTitleRename('/notes/a.org', 'Meeting: 10/30?')).toEqual({
    kind: 'rename',
    target: '/notes/Meeting 10 30.org',
  });
});

test('planTitleRename skips when the file already matches the title', () => {
  expect(planTitleRename('/notes/Plan.org', 'Plan')).toEqual({ kind: 'skip' });
});

test('planTitleRename skips titles without usable characters', () => {
  expect(planTitleRename('/notes/Plan.org', ' / ')).toEqual({ kind: 'skip' });
  expect(planTitleRename('/notes/Plan.org', '')).toEqual({ kind: 'skip' });
});

test('planTitleRename skips non-org files', () => {
  expect(planTitleRename('/notes/readme.md', 'Readme')).toEqual({ kind: 'skip' });
});

test('planTitleRename treats unicode-equivalent names as unchanged', () => {
  expect(planTitleRename('/notes/Café.org', 'Caf\u00e9')).toEqual({ kind: 'skip' });
});

test('planTitleRename reports a change that only differs in letter case', () => {
  expect(planTitleRename('/notes/plan.org', 'Plan')).toEqual({ kind: 'case-only' });
});
