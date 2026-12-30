import { expect, test } from 'vitest';
import { keepPathForm } from './keep-path-form';

test('keepPathForm keeps an absolute path when the template is absolute', () => {
  expect(keepPathForm('/notes/a.org', '/notes/b.org')).toBe('/notes/b.org');
});

test('keepPathForm makes the path relative when the template is relative', () => {
  expect(keepPathForm('notes/a.org', '/notes/b.org')).toBe('notes/b.org');
});
