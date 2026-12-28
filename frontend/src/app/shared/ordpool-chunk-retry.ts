// HACK -- Ordpool: asks again for a part of the site that is not there yet.
//
// Right after a deploy the edge answers 404 for single new files while it
// already serves the page that names them. The bundler loads each lazy part
// once, so one such answer leaves the route empty or a 3D view missing until
// the visitor reloads. The bundler forgets a part that failed, so asking again
// needs no reload, and nothing the visitor typed is lost.
// A browser that keeps a failed module script for the life of the document
// gets the original error after the last wait.

/**
 * Waits before each repeat. They add up to 31 seconds, longer than the files of
 * a deploy need to be there everywhere.
 */
export const CHUNK_RETRY_WAITS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 16_000];

type ChunkId = string | number;
export type ChunkLoader = (chunkId: ChunkId) => Promise<unknown>;

/** The bundler's error for a script that did not arrive, or arrived without the part in it. */
export const isMissingChunk = (error: unknown): boolean => error instanceof Error && error.name === 'ChunkLoadError';

/**
 * `load` with repeats. The last error reaches the caller unchanged, so a file
 * that stays away (an old tab after a deploy) fails as it does without this.
 * Any other error reaches the caller at once.
 */
export function withChunkRetry(load: ChunkLoader, waitsMs: readonly number[] = CHUNK_RETRY_WAITS_MS): ChunkLoader {
  return async (chunkId) => {
    for (const waitMs of waitsMs) {
      try {
        return await load(chunkId);
      } catch (error) {
        if (!isMissingChunk(error)) {
          throw error;
        }
      }
      await new Promise<void>((resolve) => { setTimeout(resolve, waitMs); });
    }
    return load(chunkId);
  };
}
