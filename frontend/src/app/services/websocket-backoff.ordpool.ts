// HACK -- Ordpool: reconnect and reload timing for the websocket
// (websocket.service.ts). After an outage or a deploy every open tab comes
// back; fixed short delays make them come back together. Reconnects grow
// exponentially with jitter up to a minute, and a deploy reload is spread
// over ten minutes.

/** First reconnect delay; it doubles per failed attempt. */
export const RECONNECT_BASE_MS = 2_000;
/** Longest reconnect delay. */
export const RECONNECT_MAX_MS = 60_000;

/**
 * Delay before reconnect number `attempt` (0 for the first): half the capped
 * exponential delay fixed, the other half random ("equal jitter"), so no two
 * tabs wait the same and none waits less than half.
 */
export function reconnectDelayMs(attempt: number, random: () => number = Math.random): number {
  const cap = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** Math.max(0, attempt));
  return Math.round(cap / 2 + random() * (cap / 2));
}

/** A tab reloads for a new backend version 1 to 10 minutes after it notices it. */
export const DEPLOY_RELOAD_MIN_MS = 60_000;
export const DEPLOY_RELOAD_SPREAD_MS = 540_000;

export function deployReloadDelayMs(random: () => number = Math.random): number {
  return DEPLOY_RELOAD_MIN_MS + Math.floor(random() * DEPLOY_RELOAD_SPREAD_MS);
}
