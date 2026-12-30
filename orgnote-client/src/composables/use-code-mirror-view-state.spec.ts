import { mount } from '@vue/test-utils';
import { defineComponent, h, nextTick, ref } from 'vue';
import type { BufferViewStateHandle } from 'orgnote-api';
import { beforeEach, expect, test, vi } from 'vitest';
import {
  restoreCodeMirrorViewStateFromHandle,
  saveCodeMirrorViewState,
  type CodeMirrorViewState,
} from 'src/utils/editor-view-state';
import { useCodeMirrorViewState } from './use-code-mirror-view-state';

vi.mock('src/utils/editor-view-state', () => ({
  saveCodeMirrorViewState: vi.fn(),
  restoreCodeMirrorViewStateFromHandle: vi.fn(() => true),
}));

type Handle = BufferViewStateHandle<CodeMirrorViewState>;

const view = {};
const documentKey = ref('doc-1');
const viewState = ref<Handle>({} as Handle);
const syncDocument = vi.fn();

const mountComposable = () =>
  mount(
    defineComponent({
      setup: () => {
        useCodeMirrorViewState({
          contentGetter: () => 'text',
          documentKeyGetter: () => documentKey.value,
          viewStateGetter: () => viewState.value,
          getEditorView: () => view as never,
          syncDocument,
          destroyView: vi.fn(),
        });
        return () => h('div');
      },
    }),
  );

beforeEach(() => {
  vi.mocked(saveCodeMirrorViewState).mockReset();
  vi.mocked(restoreCodeMirrorViewStateFromHandle).mockReset();
  syncDocument.mockReset();
  documentKey.value = 'doc-1';
  viewState.value = {} as Handle;
});

test('useCodeMirrorViewState moves the live view state to a new handle for the same document', async () => {
  mountComposable();
  const nextHandle = {} as Handle;

  viewState.value = nextHandle;
  await nextTick();

  expect(saveCodeMirrorViewState).toHaveBeenCalledWith(view, nextHandle);
  expect(restoreCodeMirrorViewStateFromHandle).not.toHaveBeenCalled();
});

test('useCodeMirrorViewState saves the old document state and restores the new one on switch', async () => {
  mountComposable();
  const previousHandle = viewState.value;
  const nextHandle = {} as Handle;

  documentKey.value = 'doc-2';
  viewState.value = nextHandle;
  await nextTick();

  expect(saveCodeMirrorViewState).toHaveBeenCalledWith(view, previousHandle);
  expect(restoreCodeMirrorViewStateFromHandle).toHaveBeenCalledWith(view, nextHandle);
});
