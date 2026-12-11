import { forceParsing, syntaxParserRunning, syntaxTreeAvailable } from '@codemirror/language';
import type { EditorView } from '@codemirror/view';
import { ViewPlugin } from '@codemirror/view';

const IDLE_PARSE_SLICE_MS = 20;
const DELAY_WITHOUT_IDLE_CALLBACK_MS = 50;

type Cancel = () => void;

const scheduleIdle = (callback: () => void): Cancel => {
  if (typeof requestIdleCallback === 'function') {
    const handle = requestIdleCallback(callback);
    return () => cancelIdleCallback(handle);
  }
  const handle = setTimeout(callback, DELAY_WITHOUT_IDLE_CALLBACK_MS);
  return () => clearTimeout(handle);
};

const needsDocumentParse = (view: EditorView): boolean =>
  !syntaxTreeAvailable(view.state) && !syntaxParserRunning(view);

export const documentParse = ViewPlugin.fromClass(
  class {
    private cancel?: Cancel;

    constructor(private readonly view: EditorView) {
      this.schedule();
    }

    update(): void {
      this.schedule();
    }

    destroy(): void {
      this.cancel?.();
    }

    private schedule(): void {
      if (this.cancel) return;
      this.cancel = scheduleIdle(() => this.work());
    }

    private work(): void {
      this.cancel = undefined;
      if (syntaxTreeAvailable(this.view.state)) return;
      if (needsDocumentParse(this.view)) {
        forceParsing(this.view, this.view.state.doc.length, IDLE_PARSE_SLICE_MS);
      }
      this.schedule();
    }
  },
);
