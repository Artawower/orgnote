import { EditorView } from '@codemirror/view';
import { Platform } from 'quasar';
import { DEFAULT_CONFIG } from 'src/constants/config';
import { EDITOR_BOTTOM_PANEL_ATTRIBUTE } from 'src/constants/editor-bottom-panel';
import { expect, onTestFinished, test, vi } from 'vitest';
import { nextTick, reactive, ref } from 'vue';
import { withSetup } from '../../../test/with-setup';
import { useEditorState } from './use-editor-state';

const SCREEN_HEIGHT = 700;
const SCREEN_WIDTH = 360;
const BAR_HEIGHT = 48;
const PADDING = 16;
const TOOLBAR_HEIGHT = BAR_HEIGHT + PADDING;
const LINE_HEIGHT = 20;
const LAST_LINE = 50;
const NOTE = Array.from({ length: LAST_LINE }, (_, i) => `Line ${i}`).join('\n');
const editorConfig = reactive({ ...DEFAULT_CONFIG.editor, showSpecialSymbols: true });
const tabletBelow = ref(true);
const keyboardOpened = ref(false);
const keyboardHeight = ref(0);

vi.mock('src/boot/api', () => ({
  api: {
    ui: {
      useKeyboardState: () => ({ keyboardOpened, keyboardHeight }),
      useScreenDetection: () => ({ tabletBelow }),
    },
    core: {
      useConfig: () => ({ config: { editor: editorConfig } }),
      useEditor: () => ({
        inlineWidgets: {},
        multilineWidgets: {},
        lineClasses: {},
        extensions: [],
        setActiveContext: vi.fn(),
        updateActiveContext: vi.fn(),
      }),
      useCommands: () => ({ execute: vi.fn() }),
      useKeybindings: () => ({ keybindings: [] }),
    },
  },
}));

vi.mock('src/composables/use-widget-builder', () => ({ useWidgetBuilder: () => ({}) }));
vi.mock('src/utils/dynamic-component', () => ({ useDynamicComponent: () => ({}) }));

const viewportHeight = () => SCREEN_HEIGHT - keyboardHeight.value;

// Vitest disables app CSS. Model the mobile toolbar and the default padding with the keyboard open.
const mountToolbar = () => {
  const style = document.createElement('style');
  style.textContent = `
    .cm-editor .cm-content { padding-bottom: ${PADDING}px; }
  `;
  const toolbar = document.createElement('div');
  toolbar.toggleAttribute(EDITOR_BOTTOM_PANEL_ATTRIBUTE, true);
  toolbar.getBoundingClientRect = () =>
    new DOMRect(0, viewportHeight() - TOOLBAR_HEIGHT, SCREEN_WIDTH, TOOLBAR_HEIGHT);
  document.body.append(style, toolbar);
  onTestFinished(() => {
    toolbar.remove();
    style.remove();
  });
  return toolbar;
};

// happy-dom has no layout. Supply browser measurements and clamp scrollTop like a real scroller.
const simulateScroller = (view: EditorView) => {
  const { scrollDOM, contentDOM } = view;
  let top = 0;
  Object.defineProperties(scrollDOM, {
    clientHeight: { get: viewportHeight },
    offsetHeight: { get: viewportHeight },
    clientWidth: { value: SCREEN_WIDTH },
    scrollHeight: { get: () => view.state.doc.lines * LINE_HEIGHT + view.documentPadding.bottom },
    scrollTop: {
      get: () => top,
      set: (value: number) =>
        (top = Math.max(0, Math.min(value, scrollDOM.scrollHeight - viewportHeight()))),
    },
  });
  const bounds = () => new DOMRect(0, 0, SCREEN_WIDTH, viewportHeight());
  view.dom.getBoundingClientRect = bounds;
  scrollDOM.getBoundingClientRect = bounds;
  contentDOM.getBoundingClientRect = () =>
    new DOMRect(0, -top, SCREEN_WIDTH, scrollDOM.scrollHeight);
};

const simulateCaret = (view: EditorView) => {
  const caretBottom = () => {
    const line = view.state.doc.lineAt(view.state.selection.main.head);
    return line.number * LINE_HEIGHT - view.scrollDOM.scrollTop;
  };
  vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(() => {
    const rect = new DOMRect(50, caretBottom() - LINE_HEIGHT, 1, LINE_HEIGHT);
    return Object.assign([rect], { item: (i: number) => (i === 0 ? rect : null) });
  });
  return () => viewportHeight() - caretBottom();
};

const resizeKeyboard = async (height: number) => {
  keyboardHeight.value = height;
  keyboardOpened.value = height > 0;
  await nextTick();
  await new Promise(requestAnimationFrame);
};

const setupPlatform = (mobile: boolean) => {
  const wasMobile = Platform.is.mobile;
  Platform.is.mobile = mobile;
  tabletBelow.value = mobile;
  keyboardHeight.value = 0;
  keyboardOpened.value = false;
  onTestFinished(() => {
    Platform.is.mobile = wasMobile;
    editorConfig.mobilePredictiveTyping = DEFAULT_CONFIG.editor.mobilePredictiveTyping;
  });
};

const openEditor = async (line: number, mobile = true) => {
  setupPlatform(mobile);
  const [view, app] = withSetup(() => {
    const editorViewGetter = (): EditorView => editor;
    const state = useEditorState({ editorViewGetter, onContentUpdate: vi.fn() });
    const editor = new EditorView({ state: state.createState(NOTE), parent: document.body });
    state.setupScrollMarginsWatcher(editorViewGetter);
    return editor;
  });
  onTestFinished(() => {
    app.unmount();
    view.destroy();
  });
  const toolbar = mountToolbar();
  if (!mobile) toolbar.remove();
  simulateScroller(view);
  const clearance = simulateCaret(view);
  view.dispatch({ selection: { anchor: view.state.doc.line(line).to } });
  view.focus();
  await resizeKeyboard(300);
  return { view, clearance, toolbar };
};

test('RichEditor scrolls to the focused caret when the mobile keyboard opens', async () => {
  const { view, clearance } = await openEditor(30);
  expect(view.scrollDOM.scrollTop).toBeGreaterThan(0);
  expect(clearance()).toBeGreaterThanOrEqual(TOOLBAR_HEIGHT);
});

test('RichEditor does not scroll on desktop keyboard changes', async () => {
  const { view } = await openEditor(30, false);
  expect(view.scrollDOM.scrollTop).toBe(0);
});

test('RichEditor preserves manual scrolling when the keyboard closes', async () => {
  const { view } = await openEditor(LAST_LINE);
  view.scrollDOM.scrollTop = 0;
  await resizeKeyboard(0);
  expect(view.scrollDOM.scrollTop).toBe(0);
});

test('RichEditor keeps the last line above the mobile toolbar when the keyboard opens', async () => {
  const { clearance } = await openEditor(LAST_LINE);
  expect(clearance()).toBeGreaterThanOrEqual(TOOLBAR_HEIGHT);
});

test('RichEditor keeps the caret visible when an open keyboard grows', async () => {
  const { clearance } = await openEditor(30);
  expect(clearance()).toBeGreaterThanOrEqual(TOOLBAR_HEIGHT);
  await resizeKeyboard(420);
  expect(clearance()).toBeGreaterThanOrEqual(TOOLBAR_HEIGHT);
});

test('RichEditor can scroll the last line into the upper half without adding newlines', async () => {
  const { view, clearance } = await openEditor(LAST_LINE);
  view.scrollDOM.scrollTop = view.scrollDOM.scrollHeight;
  expect(view.state.doc.toString()).toBe(NOTE);
  expect(clearance()).toBeGreaterThanOrEqual(view.scrollDOM.clientHeight / 2);
});

test('RichEditor clears the main footer when navigating with the keyboard closed', async () => {
  const { view, clearance, toolbar } = await openEditor(30);
  const footerHeight = 96;
  toolbar.getBoundingClientRect = () =>
    new DOMRect(0, viewportHeight() - footerHeight, SCREEN_WIDTH, footerHeight);
  await resizeKeyboard(0);
  view.dispatch({ selection: { anchor: NOTE.length }, scrollIntoView: true });
  await new Promise(requestAnimationFrame);
  expect(clearance()).toBeGreaterThanOrEqual(footerHeight);
});

test('RichEditor leaves an unfocused note at its manual scroll position on resize', async () => {
  const { view } = await openEditor(30);
  view.contentDOM.blur();
  view.scrollDOM.scrollTop = 0;
  await resizeKeyboard(420);
  expect(view.scrollDOM.scrollTop).toBe(0);
});

test('RichEditor enables predictive typing on mobile and respects a live opt-out', async () => {
  const { view } = await openEditor(1);
  const { contentDOM } = view;
  expect(contentDOM.getAttribute('autocorrect')).toBe('on');
  expect(contentDOM.getAttribute('writingsuggestions')).toBe('true');
  expect(contentDOM.getAttribute('autocapitalize')).toBe('sentences');
  expect(contentDOM.getAttribute('spellcheck')).toBe('true');

  editorConfig.mobilePredictiveTyping = false;
  await nextTick();
  expect(contentDOM.getAttribute('autocorrect')).toBe('off');
  expect(contentDOM.getAttribute('writingsuggestions')).toBe('false');
  expect(view.state.doc.toString()).toBe(NOTE);
});

test('RichEditor keeps predictive typing disabled on desktop', async () => {
  const { view } = await openEditor(1, false);
  expect(view.contentDOM.getAttribute('autocorrect')).toBe('off');
  expect(view.contentDOM.getAttribute('writingsuggestions')).toBe('false');
});
