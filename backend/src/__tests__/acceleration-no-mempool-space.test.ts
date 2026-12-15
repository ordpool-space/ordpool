jest.mock('axios', () => ({ __esModule: true, default: { get: jest.fn(async () => ({ data: [] })) } }));

import axios from 'axios';
import config from '../config';
import accelerationApi from '../api/services/acceleration';

/**
 * ordpool's backend never calls mempool.space (HQ CLAUDE.md, "Never call
 * mempool.space from shipping code"). mempool's accelerator service is not
 * ours, so with the shipped defaults an acceleration request (the public
 * POST /api/v1/acceleration/request/:txid) is recorded but fetches nothing.
 *
 * The config is the real one with the shipped defaults (testSetup.ts mocks
 * mempool-config.json as empty); axios is replaced at the IO boundary.
 */
describe('acceleration polling with the shipped defaults', () => {
  it('names no mempool.space data server', () => {
    expect(config.EXTERNAL_DATA_SERVER.MEMPOOL_API).not.toMatch(/mempool\.space/);
  });

  it('a requested acceleration triggers no request', async () => {
    accelerationApi.accelerationRequested('ab'.repeat(32));
    await accelerationApi.$updateAccelerations();
    expect((axios.get as jest.Mock).mock.calls.map((c) => c[0])).toEqual([]);
  });
});
