import logger from '../../logger';

/** An entry of pools-v2.json. */
export interface PoolDefinition {
  id: number;
  name: string;
  link: string;
  addresses: string[];
  tags: string[];
}

const isText = (value: unknown, most: number): value is string => typeof value === 'string' && value.length <= most;
const isListOfTexts = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => isText(entry, 100) && entry.trim() !== '') && Buffer.byteLength(JSON.stringify(value)) <= 65535;

/** Whether the table `pools` can hold the entry and a block can be matched with it. */
function isUsable(pool: any): pool is PoolDefinition {
  return typeof pool === 'object' && pool !== null
    && Number.isInteger(pool.id) && pool.id > 0 && pool.id < 2 ** 31
    && isText(pool.name, 50) && /[a-z0-9]/i.test(pool.name)
    && isText(pool.link, 255)
    && isListOfTexts(pool.addresses) && isListOfTexts(pool.tags);
}

/**
 * The entries of the bundled pool list the backend starts with. One it cannot
 * use is left out and reported, and the start goes on with the others; the
 * database keeps what it holds about that pool. The nightly refresh refuses
 * such an entry before it is committed (scripts/check-pool-definitions.py).
 */
export function usablePools(list: unknown[]): PoolDefinition[] {
  const ids = new Set<number>();
  return list.filter((pool, index): pool is PoolDefinition => {
    if (isUsable(pool) && !ids.has(pool.id)) {
      ids.add(pool.id);
      return true;
    }
    logger.err(`Entry ${index} of the mining pool list is not usable and left out: ${JSON.stringify(pool)?.slice(0, 200)}`);
    return false;
  });
}
