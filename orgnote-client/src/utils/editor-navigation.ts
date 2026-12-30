import type { OrgNoteApi } from 'orgnote-api';
import { EditorView } from '@codemirror/view';
import { getNumericCssVar } from './css-utils';

const POLL_INTERVAL_MS = 50;
const WAIT_TIMEOUT_MS = 3000;
const SCROLL_Y_MARGIN_FALLBACK = 10;
const SCROLL_Y_MARGIN_EXTRA_GAP = 8;

interface NavigateOptions {
  yMargin?: number;
}

const getEditorView = (api: OrgNoteApi): EditorView | undefined =>
  api.core.useEditor().activeContext?.editorViewGetter?.();

export const pollFor = <T>(
  get: () => T | undefined,
  timeoutMs = WAIT_TIMEOUT_MS,
): Promise<T | undefined> =>
  new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const poll = () => {
      const value = get();
      if (value !== undefined) return resolve(value);
      if (Date.now() >= deadline) return resolve(undefined);
      setTimeout(poll, POLL_INTERVAL_MS);
    };
    poll();
  });

export const waitForEditorView = async (
  api: OrgNoteApi,
  timeoutMs = WAIT_TIMEOUT_MS,
): Promise<EditorView | null> => (await pollFor(() => getEditorView(api), timeoutMs)) ?? null;

export const getEditorScrollYMargin = (): number => {
  const headerHeight = getNumericCssVar('header-height') ?? 0;
  const headerWrapperPaddingY = getNumericCssVar('header-wrapper-padding-y') ?? 0;

  const offset = headerHeight + headerWrapperPaddingY * 2;
  if (offset <= 0) return SCROLL_Y_MARGIN_FALLBACK;

  return offset + SCROLL_Y_MARGIN_EXTRA_GAP;
};

export const navigateToPosition = (
  view: EditorView,
  position: number,
  options: NavigateOptions = {},
): void => {
  const safePos = Math.min(position, view.state.doc.length);
  requestAnimationFrame(() => {
    view.focus();
    view.dispatch({
      selection: { anchor: safePos, head: safePos },
      effects: EditorView.scrollIntoView(safePos, {
        y: 'start',
        yMargin: options.yMargin ?? 0,
      }),
    });
  });
};

export const openNoteAtPosition = async (
  api: OrgNoteApi,
  path: string,
  position?: number,
): Promise<void> => {
  await api.core.useBufferViewer().open(path);
  if (position === undefined) return;
  const view = await waitForEditorView(api);
  if (!view) return;
  navigateToPosition(view, position);
};
