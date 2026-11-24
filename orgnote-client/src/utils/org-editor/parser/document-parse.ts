import { forceParsing, syntaxParserRunning, syntaxTreeAvailable } from '@codemirror/language';
import type { EditorView } from '@codemirror/view';
import { ViewPlugin } from '@codemirror/view';

/** Parse work per idle slice, below the 50 ms long-task threshold. */
const SLICE_MS = 20;
/** Delay between slices when the browser has no idle callbacks (Safari). */
const FALLBACK_DELAY_MS = 50;

type Cancel = () => void;

const scheduleIdle = (callback: () => void): Cancel => {
  if (typeof requestIdleCallback === 'function') {
    const handle = requestIdleCallback(callback);
    return () => cancelIdleCallback(handle);
  }
  const handle = setTimeout(callback, FALLBACK_DELAY_MS);
  return () => clearTimeout(handle);
};

/** CodeMirror parses up to its viewport plus a parse-ahead margin, then rests. */
const needsDocumentParse = (view: EditorView): boolean =>
  !syntaxTreeAvailable(view.state) && !syntaxParserRunning(view);

/**
 * Widgets, folding and document metadata need the AST of the whole note,
 * but CodeMirror stops parsing a long note at its viewport plus 100,000
 * characters. Once CodeMirror rests, this parses the rest in idle slices,
 * resuming the same parse each time; the finished tree is dispatched, which
 * publishes the complete AST.
 */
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
        forceParsing(this.view, this.view.state.doc.length, SLICE_MS);
      }
      this.schedule();
    }
  },
);
