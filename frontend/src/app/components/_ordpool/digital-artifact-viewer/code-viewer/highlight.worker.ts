import { highlight, HighlightRequest } from './highlight';

addEventListener('message', ({ data }: MessageEvent<HighlightRequest>) => postMessage(highlight(data)));
