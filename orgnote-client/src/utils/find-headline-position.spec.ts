import { test, expect } from 'vitest';
import { parse, withMetaInfo } from 'org-mode-ast';
import { findHeadlinePosition } from './find-headline-position';

const parseDoc = (content: string) => withMetaInfo(parse(content));

test('findHeadlinePosition returns start of matching headline', () => {
  const content = `Intro text\n* First\nbody\n* Target heading\nmore`;
  const position = findHeadlinePosition(parseDoc(content), 'Target heading');

  expect(position).toBe(content.indexOf('* Target heading'));
});

test('findHeadlinePosition finds nested headline', () => {
  const content = `* Parent\n** Child\n*** Grandchild`;
  const position = findHeadlinePosition(parseDoc(content), 'Grandchild');

  expect(position).toBe(content.indexOf('*** Grandchild'));
});

test('findHeadlinePosition ignores todo keyword, priority and tags', () => {
  const content = `* Other\n* TODO [#A] Fix the bug :work:urgent:`;
  const position = findHeadlinePosition(parseDoc(content), 'Fix the bug');

  expect(position).toBe(content.indexOf('* TODO'));
});

test('findHeadlinePosition matches raw text with markup', () => {
  const content = `* Some *bold* title`;

  expect(findHeadlinePosition(parseDoc(content), 'Some *bold* title')).toBe(0);
});

test('findHeadlinePosition matches clean text without markup', () => {
  const content = `* Some *bold* title`;

  expect(findHeadlinePosition(parseDoc(content), 'Some bold title')).toBe(0);
});

test('findHeadlinePosition returns first match when titles are duplicated', () => {
  const content = `* Same\n** Same\n* Same`;

  expect(findHeadlinePosition(parseDoc(content), 'Same')).toBe(0);
});

test('findHeadlinePosition normalizes whitespace in title', () => {
  const content = `* Multi word title`;

  expect(findHeadlinePosition(parseDoc(content), '  Multi   word title ')).toBe(0);
});

test('findHeadlinePosition returns undefined when headline is missing', () => {
  expect(findHeadlinePosition(parseDoc(`* Existing`), 'Missing')).toBeUndefined();
});

test('findHeadlinePosition does not match partial title', () => {
  expect(findHeadlinePosition(parseDoc(`* Existing heading`), 'Existing')).toBeUndefined();
});

test('findHeadlinePosition returns undefined for empty title', () => {
  expect(findHeadlinePosition(parseDoc(`* Existing`), '   ')).toBeUndefined();
});

test('findHeadlinePosition returns undefined for document without headlines', () => {
  expect(findHeadlinePosition(parseDoc('Just text'), 'Just text')).toBeUndefined();
});

test('findHeadlinePosition matches named link in title by its description', () => {
  const content = `* Title [[https://example.com][Example]]`;

  expect(findHeadlinePosition(parseDoc(content), 'Title Example')).toBe(0);
});

test('findHeadlinePosition matches plain link in title by its url', () => {
  const content = `* See [[https://example.com]] here`;

  expect(findHeadlinePosition(parseDoc(content), 'See https://example.com here')).toBe(0);
});

test('findHeadlinePosition does not match link title by its raw org syntax', () => {
  const content = `* Title [[https://example.com][Example]]`;

  expect(
    findHeadlinePosition(parseDoc(content), 'Title https://example.comExample'),
  ).toBeUndefined();
});
