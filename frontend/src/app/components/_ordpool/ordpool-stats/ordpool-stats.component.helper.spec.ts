import {
  AtomicalOpsStatistic,
  ChartType,
  FeeStatistic,
  InscriptionSizeStatistic,
  InscriptionTypeStatistic,
  MintStatistic,
  NewTokenStatistic,
  ProtocolStatistic,
} from '../../../../../../backend/src/api/explorer/_ordpool/ordpool-statistics-interface';

import { formatChartDescription, formatTimestamp, getSeriesData, getTooltipContent, STATS_INTERVAL_OPTIONS }  from './ordpool-stats.component.helper'

describe('getSeriesData', () => {
  const baseStat = {
    minHeight: 1000,
    maxHeight: 2000,
    minTime: 1734994800000, // Timestamp in milliseconds
    maxTime: 1734994800000, // Timestamp in milliseconds
  };

  const mintStats: MintStatistic[] = [
    { ...baseStat, cat21Mints: 5, inscriptionMints: 10, runeMints: 15, brc20Mints: 20, src20Mints: 25 },
  ];

  const newTokenStats: NewTokenStatistic[] = [
    { ...baseStat, runeEtchings: 30, brc20Deploys: 40, src20Deploys: 50 },
  ];

  const feeStats: FeeStatistic[] = [
    {
      ...baseStat,
      feesCat21Mints: 1000,
      feesInscriptionMints: 2000,
      feesRuneMints: 3000,
      feesNonUncommonRuneMints: 4000,
      feesBrc20Mints: 5000,
      feesSrc20Mints: 6000,
    },
  ];

  const inscriptionSizeStats: InscriptionSizeStatistic[] = [
    {
      ...baseStat,
      totalEnvelopeSize: 7000,
      totalContentSize: 8000,
      largestEnvelopeSize: 9000,
      largestContentSize: 10000,
      avgEnvelopeSize: 1100,
      avgContentSize: 1200,
    },
  ];

  const protocolStats: ProtocolStatistic[] = [
    { ...baseStat, counterparty: 60, stamp: 70, src721: 80, src101: 90 },
  ];

  const inscriptionTypeStats: InscriptionTypeStatistic[] = [
    { ...baseStat, inscriptionImages: 100, inscriptionTexts: 200, inscriptionJsons: 300 },
  ];

  it('should generate correct series data for mints', () => {
    const result = getSeriesData('mints', mintStats);
    expect(result).toEqual([
      { name: 'CAT-21', type: 'line', data: [[1734994800000, 5]] },
      { name: 'Inscriptions', type: 'line', data: [[1734994800000, 10]] },
      { name: 'Runes', type: 'line', data: [[1734994800000, 15]] },
      { name: 'BRC-20', type: 'line', data: [[1734994800000, 20]] },
      { name: 'SRC-20', type: 'line', data: [[1734994800000, 25]] },
    ]);
  });

  it('should generate correct series data for new-tokens', () => {
    const result = getSeriesData('new-tokens', newTokenStats);
    expect(result).toEqual([
      { name: 'Rune Etchings', type: 'line', data: [[1734994800000, 30]] },
      { name: 'BRC-20 Deploys', type: 'line', data: [[1734994800000, 40]] },
      { name: 'SRC-20 Deploys', type: 'line', data: [[1734994800000, 50]] },
    ]);
  });

  it('should generate correct series data for fees', () => {
    const result = getSeriesData('fees', feeStats);
    expect(result).toEqual([
      { name: 'CAT-21', type: 'line', data: [[1734994800000, 1000]] },
      { name: 'Inscriptions', type: 'line', data: [[1734994800000, 2000]] },
      { name: 'Runes', type: 'line', data: [[1734994800000, 3000]] },
      { name: 'Runes (excluding ⧉ UNCOMMON•GOODS)', type: 'line', data: [[1734994800000, 4000]] },
      { name: 'BRC-20', type: 'line', data: [[1734994800000, 5000]] },
      { name: 'SRC-20', type: 'line', data: [[1734994800000, 6000]] },
    ]);
  });

  it('should generate correct series data for inscription-sizes', () => {
    const result = getSeriesData('inscription-sizes', inscriptionSizeStats);
    expect(result).toEqual([
      { name: 'Total Envelope Size', type: 'line', data: [[1734994800000, 7000]] },
      { name: 'Total Content Size', type: 'line', data: [[1734994800000, 8000]] },
      { name: 'Largest Envelope Size', type: 'line', data: [[1734994800000, 9000]] },
      { name: 'Largest Content Size', type: 'line', data: [[1734994800000, 10000]] },
      { name: 'Average Envelope Size', type: 'line', data: [[1734994800000, 1100]] },
      { name: 'Average Content Size', type: 'line', data: [[1734994800000, 1200]] },
    ]);
  });

  it('should generate correct series data for protocols', () => {
    const result = getSeriesData('protocols', protocolStats);
    expect(result).toEqual([
      { name: 'Counterparty', type: 'line', data: [[1734994800000, 60]] },
      { name: 'Stamp', type: 'line', data: [[1734994800000, 70]] },
      { name: 'SRC-721', type: 'line', data: [[1734994800000, 80]] },
      { name: 'SRC-101', type: 'line', data: [[1734994800000, 90]] },
    ]);
  });

  it('should generate correct series data for inscription-types', () => {
    const result = getSeriesData('inscription-types', inscriptionTypeStats);
    expect(result).toEqual([
      { name: 'Images', type: 'line', data: [[1734994800000, 100]] },
      { name: 'Text', type: 'line', data: [[1734994800000, 200]] },
      { name: 'JSON', type: 'line', data: [[1734994800000, 300]] },
    ]);
  });

  it('should generate a single OTS series', () => {
    const stats = [
      { minHeight: 800000, maxHeight: 800100, minTime: 1734994800000, maxTime: 1734994800000, count: 7 },
      { minHeight: 800101, maxHeight: 800200, minTime: 1734998400000, maxTime: 1734998400000, count: 12 },
    ];
    const result = getSeriesData('ots', stats);
    expect(result).toEqual([
      { name: 'OpenTimestamps batch commits', type: 'line', data: [
        [1734994800000, 7],
        [1734998400000, 12],
      ] },
    ]);
  });

  it('groups atomical-ops by operation and carries each point source row on statRef', () => {
    // Grouped series of DIFFERENT lengths ('nft' spans two periods, 'dft' one).
    // That unevenness is exactly why a flat statistics[dataIndex] tooltip lookup
    // misaligned; each point carries statRef so the tooltip resolves the right stat.
    const t1 = 1734994800000;
    const t2 = 1734998400000;
    const nftA: AtomicalOpsStatistic = { minHeight: 1, maxHeight: 2, minTime: t1, maxTime: t1, operation: 'nft', count: 3 };
    const nftB: AtomicalOpsStatistic = { minHeight: 3, maxHeight: 4, minTime: t2, maxTime: t2, operation: 'nft', count: 5 };
    const dft: AtomicalOpsStatistic = { minHeight: 5, maxHeight: 6, minTime: t2, maxTime: t2, operation: 'dft', count: 7 };

    const result = getSeriesData('atomical-ops', [nftA, nftB, dft]) as any[];

    expect(result).toHaveLength(2);
    // Find by point count (the two grouped ops have 2 and 1 points); robust to
    // how ATOMICAL_OPERATION_LABELS renames the op for the legend.
    const nftSeries = result.find((s) => s.data.length === 2);
    const dftSeries = result.find((s) => s.data.length === 1);

    expect(nftSeries.data).toEqual([
      { value: [t1, 3], statRef: nftA },
      { value: [t2, 5], statRef: nftB },
    ]);
    expect(dftSeries.data).toEqual([
      { value: [t2, 7], statRef: dft },
    ]);
    expect(nftSeries.data.length).not.toBe(dftSeries.data.length);
  });

  it('should throw an error for unsupported chart type', () => {
    expect(() => {
      getSeriesData('unsupported-type' as any, []);
    }).toThrow('Unsupported chart type: unsupported-type');
  });

  it('should handle empty statistics gracefully', () => {
    const result = getSeriesData('mints', []);
    expect(result).toEqual([
      { name: 'CAT-21', type: 'line', data: [] },
      { name: 'Inscriptions', type: 'line', data: [] },
      { name: 'Runes', type: 'line', data: [] },
      { name: 'BRC-20', type: 'line', data: [] },
      { name: 'SRC-20', type: 'line', data: [] },
    ]);
  });
});

describe('getTooltipContent', () => {
  const baseStat = {
    minHeight: 1000,
    maxHeight: 2000,
    minTime: 1734994800,
    maxTime: 1734994800,
  };

  const mintStat: MintStatistic = {
    ...baseStat,
    cat21Mints: 5,
    inscriptionMints: 10,
    runeMints: 15,
    brc20Mints: 20,
    src20Mints: 25,
  };

  const newTokenStat: NewTokenStatistic = {
    ...baseStat,
    runeEtchings: 30,
    brc20Deploys: 40,
    src20Deploys: 50,
  };

  const feeStat: FeeStatistic = {
    ...baseStat,
    feesCat21Mints: 1000,
    feesInscriptionMints: 2000,
    feesRuneMints: 3000,
    feesNonUncommonRuneMints: 4000,
    feesBrc20Mints: 5000,
    feesSrc20Mints: 6000,
  };

  const inscriptionSizeStat: InscriptionSizeStatistic = {
    ...baseStat,
    totalEnvelopeSize: 7000,
    totalContentSize: 8000,
    largestEnvelopeSize: 9000,
    largestContentSize: 10000,
    avgEnvelopeSize: 1100,
    avgContentSize: 1200,
  };

  const protocolStat: ProtocolStatistic = {
    ...baseStat,
    counterparty: 60,
    stamp: 70,
    src721: 80,
    src101: 90,
  };

  const inscriptionTypeStat: InscriptionTypeStatistic = {
    ...baseStat,
    inscriptionImages: 100,
    inscriptionTexts: 200,
    inscriptionJsons: 300,
  };

  it('should generate correct tooltip content for mints', () => {
    const result = getTooltipContent('mints', mintStat);
    expect(result).toContain('CAT-21: 5');
    expect(result).toContain('Inscriptions: 10');
    expect(result).toContain('Runes: 15');
    expect(result).toContain('BRC-20: 20');
    expect(result).toContain('SRC-20: 25');
  });

  it('should generate correct tooltip content for new-tokens', () => {
    const result = getTooltipContent('new-tokens', newTokenStat);
    expect(result).toContain('Rune Etchings: 30');
    expect(result).toContain('BRC-20 Deploys: 40');
    expect(result).toContain('SRC-20 Deploys: 50');
  });

  it('should generate correct tooltip content for fees', () => {
    const result = getTooltipContent('fees', feeStat);
    expect(result).toContain('CAT-21: 1000');
    expect(result).toContain('Inscriptions: 2000');
    expect(result).toContain('Runes: 3000');
    // The non-uncommon-runes line renders as "Runes: 4000 <small>(excluding
    // ⧉ UNCOMMON•GOODS)</small>"; assert the value + the label fragment so the
    // feesNonUncommonRuneMints row is actually pinned in the tooltip.
    expect(result).toContain('Runes: 4000');
    expect(result).toContain('(excluding ⧉ UNCOMMON•GOODS)');
    expect(result).toContain('BRC-20: 5000');
    expect(result).toContain('SRC-20: 6000');
  });

  it('should generate correct tooltip content for inscription-sizes', () => {
    const result = getTooltipContent('inscription-sizes', inscriptionSizeStat);
    expect(result).toContain('Total Envelope Size: 7000');
    expect(result).toContain('Total Content Size: 8000');
    expect(result).toContain('Largest Envelope Size: 9000');
    expect(result).toContain('Largest Content Size: 10000');
    expect(result).toContain('Average Envelope Size: 1100');
    expect(result).toContain('Average Content Size: 1200');
  });

  it('should generate correct tooltip content for protocols', () => {
    const result = getTooltipContent('protocols', protocolStat);
    expect(result).toContain('Counterparty: 60');
    expect(result).toContain('Stamp: 70');
    expect(result).toContain('SRC-721: 80');
    expect(result).toContain('SRC-101: 90');
  });

  it('should generate correct tooltip content for inscription-types', () => {
    const result = getTooltipContent('inscription-types', inscriptionTypeStat);
    expect(result).toContain('Images: 100');
    expect(result).toContain('Text: 200');
    expect(result).toContain('JSON: 300');
  });

  it('should generate correct tooltip content for ots', () => {
    const stat = { minHeight: 800000, maxHeight: 800001, minTime: 1, maxTime: 2, count: 9 };
    const result = getTooltipContent('ots', stat);
    expect(result).toContain('Block Range: 800000 – 800001');
    expect(result).toContain('OTS batch commits: 9');
  });

  it('should throw an error for unsupported chart type', () => {
    expect(() => getTooltipContent('unsupported-type' as ChartType, mintStat)).toThrow(
      'Unsupported chart type: unsupported-type'
    );
  });
});

describe('formatTimestamp', () => {
  it('formats a valid timestamp correctly', () => {
    const timestamp = 1672531199; // Corresponds to "2023-12-32 23:59:59 GMT"
    const result = formatTimestamp(timestamp * 1000);
    expect(result).toBe('2022-12-31 23:59:59');
  });

  it('handles the Unix epoch correctly', () => {
    const timestamp = 0; // Unix epoch start
    const result = formatTimestamp(timestamp * 1000);
    expect(result).toBe('1970-01-01 00:00:00');
  });

  it('formats a timestamp in the far future correctly', () => {
    const timestamp = 32503680000; // Year 3000-01-01 00:00:00
    const result = formatTimestamp(timestamp * 1000);
    expect(result).toBe('3000-01-01 00:00:00');
  });
});
describe('the interval selector', () => {
  it('offers 1h to all, shortest first, all the longest', () => {
    expect(STATS_INTERVAL_OPTIONS).toEqual(['1h', '24h', '1w', '1m', '3m', '6m', '1y', '2y', '3y', '4y', 'all']);
  });

  it('describes every period it offers', () => {
    for (const interval of STATS_INTERVAL_OPTIONS) {
      expect(formatChartDescription('mints', interval, 'day')).not.toContain('undefined');
    }
    expect(formatChartDescription('mints', 'all', 'day')).toContain('over the whole history since the first inscription');
  });
});
