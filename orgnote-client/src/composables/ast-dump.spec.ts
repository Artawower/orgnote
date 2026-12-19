import { afterEach, expect, test, vi } from 'vitest';
import { nextTick, ref, shallowRef } from 'vue';
import * as parser from 'orgnote-api/parser';
import type { OrgNode } from 'orgnote-api/parser';
import { useAstDump } from './ast-dump';

vi.mock('orgnote-api/parser', async (importOriginal) => {
  const original = await importOriginal<typeof parser>();
  return { ...original, formatOrgTreeLines: vi.fn(original.formatOrgTreeLines) };
});

afterEach(() => vi.mocked(parser.formatOrgTreeLines).mockClear());

const TEXT = '[7-10]\nxyz\n';

test('useAstDump formats a tree once while only the cursor moves', async () => {
  const orgNode = shallowRef<OrgNode | undefined>(parser.parseOrg(TEXT));
  const cursor = ref(0);
  const dump = useAstDump(orgNode, cursor);
  void dump.value;

  cursor.value = 8;
  await nextTick();
  void dump.value;

  expect(parser.formatOrgTreeLines).toHaveBeenCalledTimes(1);
});

test('useAstDump formats again when the tree is replaced', async () => {
  const orgNode = shallowRef<OrgNode | undefined>(parser.parseOrg(TEXT));
  const dump = useAstDump(orgNode, ref(0));
  void dump.value;

  orgNode.value = parser.parseOrg('* Fake\n');
  await nextTick();

  expect(dump.value).toContain('headline [0-7]');
  expect(parser.formatOrgTreeLines).toHaveBeenCalledTimes(2);
});

test('useAstDump highlights the range in the header of the node at the cursor only', () => {
  const dump = useAstDump(shallowRef<OrgNode | undefined>(parser.parseOrg(TEXT)), ref(8));
  const highlighted = dump.value.split('\n').filter((line) => line.includes('highlighted-range'));

  expect(highlighted).toHaveLength(1);
  expect(highlighted[0]).toContain('&quot;xyz&quot;');
  expect(highlighted[0]).not.toContain('[7-10]&quot;');
});

test('useAstDump is empty without a tree', () => {
  expect(useAstDump(shallowRef<OrgNode | undefined>(undefined), ref(0)).value).toBe('');
});
