import { highlight, HighlightRequest } from './highlight';

/** Jest has no workers: this one runs the worker's own code, and answers later, as a worker does. */
export function createHighlightWorker(): Worker {
  let ended = false;
  const worker = {
    onmessage: null as ((e: { data: unknown }) => void) | null,
    onerror: null,
    postMessage: (request: HighlightRequest) => { setTimeout(() => { if (!ended) { worker.onmessage?.({ data: highlight(request) }); } }); },
    terminate: () => { ended = true; },
  };
  return worker as unknown as Worker;
}
