/** A worker that answers each HighlightRequest with a HighlightAnswer. The bundler finds the worker's file by exactly this expression. */
export function createHighlightWorker(): Worker {
  return new Worker(new URL('./highlight.worker', import.meta.url));
}
