import { expect, test } from 'vitest';
import { isMissingEntryError } from '../is-missing-entry-error';

const createFsError = (code: string): Error => Object.assign(new Error(code), { code });

test('isMissingEntryError detects a missing entry', () => {
  expect(isMissingEntryError(createFsError('ENOENT'))).toBe(true);
});

test('isMissingEntryError detects a missing parent directory', () => {
  expect(isMissingEntryError(createFsError('ENOTDIR'))).toBe(true);
});

test('isMissingEntryError rejects other filesystem errors', () => {
  expect(isMissingEntryError(createFsError('EACCES'))).toBe(false);
});

test('isMissingEntryError rejects errors without a code', () => {
  expect(isMissingEntryError(new Error('ENOENT'))).toBe(false);
});

test('isMissingEntryError rejects non-error values', () => {
  expect(isMissingEntryError({ code: 'ENOENT' })).toBe(false);
});
