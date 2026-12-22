/**
 * @test-kind unit
 * Real:   contentScanFor, and ordpool-sdk's Cat21Service and UtxoContentScanner constructed with its answer
 * Faked:  nothing
 * Proves: the content-scan setting follows the app's network: mainnet gets the SDK's always-on setting, a test network (the regtest e2e builds) runs with rare palindromes off; and the SDK accepts both for a service of that network
 */
import { Cat21Service, Network, UtxoContentScanner } from 'ordpool-sdk';

import { contentScanFor } from './sdk-tokens';

const ENDPOINTS = { mempoolApiUrl: 'http://m', cat21ApiUrl: 'http://c', ordApiUrl: 'http://o', cat21OrdApiUrl: 'http://co' };

describe('contentScanFor', () => {
  it('mainnet: the always-on setting, with no palindrome switch to turn off', () => {
    expect(contentScanFor(Network.Mainnet)).toEqual({ network: Network.Mainnet });
  });

  it('regtest: palindromes off, named explicitly as the SDK requires on a test network', () => {
    expect(contentScanFor(Network.Regtest)).toEqual({ network: Network.Regtest, rarePalindromes: 'off' });
  });

  it.each([Network.Mainnet, Network.Regtest])('a Cat21Service and a scanner of %s accept the setting for their own network', (network) => {
    const config = { ...ENDPOINTS, contentScan: contentScanFor(network) };
    expect(() => new Cat21Service(config, network)).not.toThrow();
    expect(() => new UtxoContentScanner(config)).not.toThrow();
  });

  it('a Cat21Service refuses a setting for another network, so a mainnet build cannot scan with a regtest setting', () => {
    expect(() => new Cat21Service({ ...ENDPOINTS, contentScan: contentScanFor(Network.Regtest) }, Network.Mainnet)).toThrow();
  });
});
