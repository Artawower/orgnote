import { expect, test } from 'vitest';
import {
  MAX_FILE_BASE_NAME_BYTES,
  fileNameKey,
  findAvailableBaseName,
  getNoteExtension,
  titleToNoteFileName,
  toSafeFileBaseName,
} from '../note-file-name';
import { createSyncPathIgnore } from '../../sync/scan';

test('toSafeFileBaseName keeps ordinary titles unchanged', () => {
  expect(toSafeFileBaseName('Architecture notes, part 2 (draft)')).toBe(
    'Architecture notes, part 2 (draft)'
  );
});

test('toSafeFileBaseName keeps unicode letters', () => {
  expect(toSafeFileBaseName('Заметки о проекте')).toBe('Заметки о проекте');
});

test('toSafeFileBaseName replaces path separators and reserved characters', () => {
  expect(toSafeFileBaseName('Projects / Ideas: 10:30? <a|b> "x" *\\')).toBe(
    'Projects Ideas 10 30 a b x'
  );
});

test('toSafeFileBaseName removes control characters and collapses whitespace', () => {
  expect(toSafeFileBaseName('a\u0000b\tc\n\nd\u007f')).toBe('a b c d');
});

test('toSafeFileBaseName trims leading and trailing dots and spaces', () => {
  expect(toSafeFileBaseName('  ..Hidden. ')).toBe('Hidden');
});

test('toSafeFileBaseName returns empty string for names without content', () => {
  ['', '   ', '.', '..', '///', '\u0000'].forEach((title) =>
    expect(toSafeFileBaseName(title), JSON.stringify(title)).toBe('')
  );
});

test('toSafeFileBaseName escapes Windows reserved device names', () => {
  expect(toSafeFileBaseName('CON')).toBe('CON_');
  expect(toSafeFileBaseName('lpt1')).toBe('lpt1_');
  expect(toSafeFileBaseName('Console')).toBe('Console');
});

test('toSafeFileBaseName normalizes unicode to NFC', () => {
  expect(toSafeFileBaseName('Café')).toBe('Café');
});

test('toSafeFileBaseName limits length in bytes without splitting characters', () => {
  const name = toSafeFileBaseName('я'.repeat(MAX_FILE_BASE_NAME_BYTES));

  expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(
    MAX_FILE_BASE_NAME_BYTES
  );
  expect(name).toBe('я'.repeat(MAX_FILE_BASE_NAME_BYTES / 2));
});

test('titleToNoteFileName appends the extension', () => {
  expect(titleToNoteFileName('Meeting: notes')).toBe('Meeting notes.org');
  expect(titleToNoteFileName('Secret', '.org.gpg')).toBe('Secret.org.gpg');
});

test('titleToNoteFileName returns undefined for empty titles', () => {
  expect(titleToNoteFileName(' / ')).toBeUndefined();
});

test('getNoteExtension keeps encrypted org extension', () => {
  expect(getNoteExtension('/notes/a.org.gpg')).toBe('.org.gpg');
  expect(getNoteExtension('/notes/a.org')).toBe('.org');
  expect(getNoteExtension('/notes/a.txt')).toBe('.org');
});

test('fileNameKey ignores case and unicode form', () => {
  expect(fileNameKey('README.org')).toBe(fileNameKey('readme.org'));
  expect(fileNameKey('Café.org')).toBe(fileNameKey('Café.org'));
});

test('findAvailableBaseName returns the base name when it is free', () => {
  expect(findAvailableBaseName('Untitled', '.org', [])).toBe('Untitled');
});

test('findAvailableBaseName returns the first free number', () => {
  expect(
    findAvailableBaseName('Untitled', '.org', ['Untitled.org', 'Untitled 2.org'])
  ).toBe('Untitled 1');
});

test('findAvailableBaseName compares names without case', () => {
  expect(findAvailableBaseName('Untitled', '.org', ['untitled.ORG'])).toBe(
    'Untitled 1'
  );
});

test('findAvailableBaseName ignores files with other extensions', () => {
  expect(findAvailableBaseName('Untitled', '.org', ['Untitled.md'])).toBe(
    'Untitled'
  );
});

test('toSafeFileBaseName escapes reserved device names followed by extensions', () => {
  expect(toSafeFileBaseName('CON.txt')).toBe('CON_.txt');
  expect(toSafeFileBaseName('LPT1.backup')).toBe('LPT1_.backup');
  expect(toSafeFileBaseName('aux .md')).toBe('aux_.md');
});

test('toSafeFileBaseName never produces sync conflict names', () => {
  expect(toSafeFileBaseName('Note.sync-conflict-123-device')).toBe(
    'Note sync-conflict-123-device'
  );
});

test('toSafeFileBaseName stops at the first character that does not fit', () => {
  const name = toSafeFileBaseName(
    `${'a'.repeat(MAX_FILE_BASE_NAME_BYTES - 1)}🙂z`
  );

  expect(name).toBe('a'.repeat(MAX_FILE_BASE_NAME_BYTES - 1));
});

test('getNoteExtension uses the same case-sensitive suffix rule as isOrgFile', () => {
  expect(getNoteExtension('/notes/a.ORG.GPG')).toBe('.org');
});

test('toSafeFileBaseName never produces sync stage or prior names', () => {
  const ignore = createSyncPathIgnore();
  [
    'x.sync-stage-y',
    'x.sync-prior-y',
    'Note.sync-conflict-123-device',
    'X.SYNC-STAGE-y',
  ].forEach((title) => {
    const fileName = titleToNoteFileName(title) ?? '';
    expect(ignore(`/notes/${fileName}`), fileName).toBe(false);
  });
});

test('toSafeFileBaseName escapes superscript device names', () => {
  expect(toSafeFileBaseName('COM\u00b9.txt')).toBe('COM\u00b9_.txt');
  expect(toSafeFileBaseName('lpt\u00b3')).toBe('lpt\u00b3_');
});

test('toSafeFileBaseName keeps escaped reserved names within the byte limit', () => {
  const name = toSafeFileBaseName(`CON.${'x'.repeat(MAX_FILE_BASE_NAME_BYTES)}`);

  expect(name.startsWith('CON_.')).toBe(true);
  expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(MAX_FILE_BASE_NAME_BYTES);
});
