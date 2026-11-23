import { test, expect } from 'vitest';
import { parseOrg } from 'orgnote-api/parser';
import { getKeywordMarker, getKeywordName, getKeywordValue } from './utils';

test('getKeywordName extracts keyword name from title keyword', () => {
  const ast = parseOrg('#+TITLE: My Title');
  const keyword = ast.children?.[0];
  expect(getKeywordName(keyword!)).toBe('title');
});

test('getKeywordName extracts keyword name from description keyword', () => {
  const ast = parseOrg('#+DESCRIPTION: Some note summary');
  const keyword = ast.children?.[0];
  expect(getKeywordName(keyword!)).toBe('description');
});

test('getKeywordName returns lowercase keyword name', () => {
  const ast = parseOrg('#+TITLE: Test');
  const keyword = ast.children?.[0];
  expect(getKeywordName(keyword!)).toBe('title');
});

test('getKeywordName returns null for non-keyword node', () => {
  const ast = parseOrg('Just some text');
  const node = ast.children?.[0];
  expect(getKeywordName(node!)).toBeNull();
});

test('getKeywordName returns null for keyword without colon', () => {
  const ast = parseOrg('#+INVALID');
  const keyword = ast.children?.[0];
  expect(getKeywordName(keyword!)).toBeNull();
});

test('getKeywordValue extracts value from keyword with space after colon', () => {
  const ast = parseOrg('#+TITLE: My Title');
  const keyword = ast.children?.[0];
  expect(getKeywordValue(keyword!)).toBe('My Title');
});

test('getKeywordValue extracts value from keyword without space after colon', () => {
  const ast = parseOrg('#+TITLE:NoSpace');
  const keyword = ast.children?.[0];
  expect(getKeywordValue(keyword!)).toBe('NoSpace');
});

test('getKeywordValue returns empty string for keyword with empty value', () => {
  const ast = parseOrg('#+TITLE:');
  const keyword = ast.children?.[0];
  expect(getKeywordValue(keyword!)).toBe('');
});

test('getKeywordMarker extracts marker without separator space', () => {
  const ast = parseOrg('#+TITLE: My Title');
  const keyword = ast.children?.[0];
  expect(getKeywordMarker(keyword!)).toBe('#+TITLE:');
});

test('getKeywordMarker excludes value from compact keyword syntax', () => {
  const ast = parseOrg('#+TITLE:My Title');
  const keyword = ast.children?.[0];
  expect(getKeywordMarker(keyword!)).toBe('#+TITLE:');
});

test('getKeywordValue keeps compact keyword value words', () => {
  const ast = parseOrg('#+TITLE:My Title');
  const keyword = ast.children?.[0];
  expect(getKeywordValue(keyword!)).toBe('My Title');
});

test('getKeywordValue returns empty string for keyword with only whitespace', () => {
  const ast = parseOrg('#+TITLE:   ');
  const keyword = ast.children?.[0];
  expect(getKeywordValue(keyword!)).toBe('');
});

test('getKeywordValue trims whitespace from value', () => {
  const ast = parseOrg('#+TITLE:   Padded Value   ');
  const keyword = ast.children?.[0];
  expect(getKeywordValue(keyword!)).toBe('Padded Value');
});