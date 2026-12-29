import {
  Brc20DeployAttempt,
  Cat21Mint,
  compactToBrc20DeployAttempts,
  compactToMinimalCat21Mints,
  compactToMintActivity,
  compactToRuneEtchAttempts,
  compactToSrc20DeployAttempts,
  getEmptyStats,
  getFirstInscriptionHeight,
  InscriptionSizeAggregate,
  OrdpoolStats,
  sanitizeU128,
  sanitizeU64,
  sanitizeU8,
  Src20DeployAttempt,
  tickerKey,
  traitsToCompactColors,
} from 'ordpool-parser';

import { RowDataPacket } from 'mysql2';
import DB, { GROUP_CONCAT_MAX_LEN, TransactionQuery } from '../database';
import logger from '../logger';
import config from '../config';


export interface OrdpoolDatabaseBlock {
  id: string;
  height: number;

  amountsAtomical: number;
  amountsAtomicalMint: number;
  amountsAtomicalUpdate: number;

  amountsCounterparty: number;
  amountsStamp: number;
  amountsSrc721: number;
  amountsSrc101: number;

  amountsCat21: number;
  amountsCat21Mint: number;

  amountsInscription: number;
  amountsInscriptionMint: number;
  amountsInscriptionImage: number;
  amountsInscriptionText: number;
  amountsInscriptionJson: number;

  amountsRune: number;
  amountsRuneEtch: number;
  amountsRuneMint: number;
  amountsRuneCenotaph: number;

  amountsBrc20: number;
  amountsBrc20Deploy: number;
  amountsBrc20Mint: number;
  amountsBrc20Transfer: number;

  amountsSrc20: number;
  amountsSrc20Deploy: number;
  amountsSrc20Mint: number;
  amountsSrc20Transfer: number;

  feesRuneMints: number;
  feesNonUncommonRuneMints: number;
  feesBrc20Mints: number;
  feesSrc20Mints: number;
  feesCat21Mints: number;
  feesAtomicals: number;
  feesInscriptionMints: number;
  feesInscriptionImageMints: number;
  feesInscriptionTextMints: number;
  feesInscriptionJsonMints: number;

  inscriptionsTotalEnvelopeSize: number;
  inscriptionsTotalContentSize: number;
  inscriptionsLargestEnvelopeSize: number;
  inscriptionsLargestContentSize: number;
  inscriptionsLargestEnvelopeInscriptionId: string | null;
  inscriptionsLargestContentInscriptionId: string | null;
  inscriptionsAverageEnvelopeSize: number;
  inscriptionsAverageContentSize: number;

  // Per-content-type inscription size aggregates (image bucket)
  inscriptionsImageTotalEnvelopeSize: number;
  inscriptionsImageTotalContentSize: number;
  inscriptionsImageLargestEnvelopeSize: number;
  inscriptionsImageLargestContentSize: number;
  inscriptionsImageLargestEnvelopeInscriptionId: string | null;
  inscriptionsImageLargestContentInscriptionId: string | null;
  inscriptionsImageAverageEnvelopeSize: number;
  inscriptionsImageAverageContentSize: number;

  // Text bucket
  inscriptionsTextTotalEnvelopeSize: number;
  inscriptionsTextTotalContentSize: number;
  inscriptionsTextLargestEnvelopeSize: number;
  inscriptionsTextLargestContentSize: number;
  inscriptionsTextLargestEnvelopeInscriptionId: string | null;
  inscriptionsTextLargestContentInscriptionId: string | null;
  inscriptionsTextAverageEnvelopeSize: number;
  inscriptionsTextAverageContentSize: number;

  // JSON bucket
  inscriptionsJsonTotalEnvelopeSize: number;
  inscriptionsJsonTotalContentSize: number;
  inscriptionsJsonLargestEnvelopeSize: number;
  inscriptionsJsonLargestContentSize: number;
  inscriptionsJsonLargestEnvelopeInscriptionId: string | null;
  inscriptionsJsonLargestContentInscriptionId: string | null;
  inscriptionsJsonAverageEnvelopeSize: number;
  inscriptionsJsonAverageContentSize: number;

  // Compression telemetry
  inscriptionsBrotliCount: number;
  inscriptionsGzipCount: number;
  inscriptionsCompressedEnvelopeBytes: number;

  // CAT-21 block-level aggregates
  cat21GenesisCount: number;
  cat21AvgFeeRate: number | null;
  cat21MinFeeRate: number | null;
  cat21MaxFeeRate: number | null;

  // Rune block-level aggregates (with UNCOMMON•GOODS split)
  runesUniqueMintsCount: number;
  runesUniqueMintsCountNonUncommon: number;
  runesTopMintCount: number;
  runesTopMintCountNonUncommon: number;

  runesMostActiveMint: string | null;
  runesMostActiveNonUncommonMint: string | null;
  brc20MostActiveMint: string | null;
  src20MostActiveMint: string | null;

  analyserVersion: number;

  runeMintActivity: string;
  brc20MintActivity: string;
  src20MintActivity: string;
  cat21MintActivity: string;

  runeEtchAttempts: string;
  brc20DeployAttempts: string;
  src20DeployAttempts: string;
  brc20DeployTermsCut: number;
  src20DeployTermsCut: number;
  atomicalOps: string;
  counterpartyMessages: string;
}

export const ORDPOOL_BLOCK_DB_FIELDS = `

  /* HACK -- Ordpool stats */
  ordpool_stats.amounts_atomical                             AS amountsAtomical,
  ordpool_stats.amounts_atomical_mint                        AS amountsAtomicalMint,
  ordpool_stats.amounts_atomical_update                      AS amountsAtomicalUpdate,
  ordpool_stats.amounts_atomical_image                       AS amountsAtomicalImage,
  ordpool_stats.amounts_atomical_text                        AS amountsAtomicalText,
  ordpool_stats.amounts_atomical_json                        AS amountsAtomicalJson,

  ordpool_stats.amounts_counterparty                         AS amountsCounterparty,
  ordpool_stats.amounts_stamp                                AS amountsStamp,
  ordpool_stats.amounts_stamp_image                          AS amountsStampImage,
  ordpool_stats.amounts_stamp_text                           AS amountsStampText,
  ordpool_stats.amounts_stamp_json                           AS amountsStampJson,
  ordpool_stats.amounts_src721                               AS amountsSrc721,
  ordpool_stats.amounts_src101                               AS amountsSrc101,

  ordpool_stats.amounts_cat21                                AS amountsCat21,
  ordpool_stats.amounts_cat21_mint                           AS amountsCat21Mint,

  ordpool_stats.amounts_inscription                          AS amountsInscription,
  ordpool_stats.amounts_inscription_mint                     AS amountsInscriptionMint,
  ordpool_stats.amounts_inscription_image                    AS amountsInscriptionImage,
  ordpool_stats.amounts_inscription_text                     AS amountsInscriptionText,
  ordpool_stats.amounts_inscription_json                     AS amountsInscriptionJson,

  ordpool_stats.amounts_rune                                 AS amountsRune,
  ordpool_stats.amounts_rune_etch                            AS amountsRuneEtch,
  ordpool_stats.amounts_rune_mint                            AS amountsRuneMint,
  ordpool_stats.amounts_rune_cenotaph                        AS amountsRuneCenotaph,

  ordpool_stats.amounts_brc20                                AS amountsBrc20,
  ordpool_stats.amounts_brc20_deploy                         AS amountsBrc20Deploy,
  ordpool_stats.amounts_brc20_mint                           AS amountsBrc20Mint,
  ordpool_stats.amounts_brc20_transfer                       AS amountsBrc20Transfer,

  ordpool_stats.amounts_src20                                AS amountsSrc20,
  ordpool_stats.amounts_src20_deploy                         AS amountsSrc20Deploy,
  ordpool_stats.amounts_src20_mint                           AS amountsSrc20Mint,
  ordpool_stats.amounts_src20_transfer                       AS amountsSrc20Transfer,

  ordpool_stats.amounts_alkanes                              AS amountsAlkanes,

  ordpool_stats.fees_rune_mints                              AS feesRuneMints,
  ordpool_stats.fees_non_uncommon_rune_mints                 AS feesNonUncommonRuneMints,
  ordpool_stats.fees_brc20_mints                             AS feesBrc20Mints,
  ordpool_stats.fees_src20_mints                             AS feesSrc20Mints,
  ordpool_stats.fees_cat21_mints                             AS feesCat21Mints,
  ordpool_stats.fees_atomicals                               AS feesAtomicals,
  ordpool_stats.fees_inscription_mints                       AS feesInscriptionMints,
  ordpool_stats.fees_inscription_image_mints                 AS feesInscriptionImageMints,
  ordpool_stats.fees_inscription_text_mints                  AS feesInscriptionTextMints,
  ordpool_stats.fees_inscription_json_mints                  AS feesInscriptionJsonMints,

  ordpool_stats.inscriptions_total_envelope_size             AS inscriptionsTotalEnvelopeSize,
  ordpool_stats.inscriptions_total_content_size              AS inscriptionsTotalContentSize,
  ordpool_stats.inscriptions_largest_envelope_size           AS inscriptionsLargestEnvelopeSize,
  ordpool_stats.inscriptions_largest_content_size            AS inscriptionsLargestContentSize,
  ordpool_stats.inscriptions_largest_envelope_inscription_id AS inscriptionsLargestEnvelopeInscriptionId,
  ordpool_stats.inscriptions_largest_content_inscription_id  AS inscriptionsLargestContentInscriptionId,
  ordpool_stats.inscriptions_average_envelope_size           AS inscriptionsAverageEnvelopeSize,
  ordpool_stats.inscriptions_average_content_size            AS inscriptionsAverageContentSize,

  /* per-content-type inscription size aggregates */
  ordpool_stats.inscriptions_image_total_envelope_size              AS inscriptionsImageTotalEnvelopeSize,
  ordpool_stats.inscriptions_image_total_content_size               AS inscriptionsImageTotalContentSize,
  ordpool_stats.inscriptions_image_largest_envelope_size            AS inscriptionsImageLargestEnvelopeSize,
  ordpool_stats.inscriptions_image_largest_content_size             AS inscriptionsImageLargestContentSize,
  ordpool_stats.inscriptions_image_largest_envelope_inscription_id  AS inscriptionsImageLargestEnvelopeInscriptionId,
  ordpool_stats.inscriptions_image_largest_content_inscription_id   AS inscriptionsImageLargestContentInscriptionId,
  ordpool_stats.inscriptions_image_average_envelope_size            AS inscriptionsImageAverageEnvelopeSize,
  ordpool_stats.inscriptions_image_average_content_size             AS inscriptionsImageAverageContentSize,

  ordpool_stats.inscriptions_text_total_envelope_size               AS inscriptionsTextTotalEnvelopeSize,
  ordpool_stats.inscriptions_text_total_content_size                AS inscriptionsTextTotalContentSize,
  ordpool_stats.inscriptions_text_largest_envelope_size             AS inscriptionsTextLargestEnvelopeSize,
  ordpool_stats.inscriptions_text_largest_content_size              AS inscriptionsTextLargestContentSize,
  ordpool_stats.inscriptions_text_largest_envelope_inscription_id   AS inscriptionsTextLargestEnvelopeInscriptionId,
  ordpool_stats.inscriptions_text_largest_content_inscription_id    AS inscriptionsTextLargestContentInscriptionId,
  ordpool_stats.inscriptions_text_average_envelope_size             AS inscriptionsTextAverageEnvelopeSize,
  ordpool_stats.inscriptions_text_average_content_size              AS inscriptionsTextAverageContentSize,

  ordpool_stats.inscriptions_json_total_envelope_size               AS inscriptionsJsonTotalEnvelopeSize,
  ordpool_stats.inscriptions_json_total_content_size                AS inscriptionsJsonTotalContentSize,
  ordpool_stats.inscriptions_json_largest_envelope_size             AS inscriptionsJsonLargestEnvelopeSize,
  ordpool_stats.inscriptions_json_largest_content_size              AS inscriptionsJsonLargestContentSize,
  ordpool_stats.inscriptions_json_largest_envelope_inscription_id   AS inscriptionsJsonLargestEnvelopeInscriptionId,
  ordpool_stats.inscriptions_json_largest_content_inscription_id    AS inscriptionsJsonLargestContentInscriptionId,
  ordpool_stats.inscriptions_json_average_envelope_size             AS inscriptionsJsonAverageEnvelopeSize,
  ordpool_stats.inscriptions_json_average_content_size              AS inscriptionsJsonAverageContentSize,

  /* compression telemetry */
  ordpool_stats.inscriptions_brotli_count                  AS inscriptionsBrotliCount,
  ordpool_stats.inscriptions_gzip_count                    AS inscriptionsGzipCount,
  ordpool_stats.inscriptions_compressed_envelope_bytes     AS inscriptionsCompressedEnvelopeBytes,

  /* CAT-21 block-level aggregates */
  ordpool_stats.cat21_genesis_count                        AS cat21GenesisCount,
  ordpool_stats.cat21_avg_fee_rate                         AS cat21AvgFeeRate,
  ordpool_stats.cat21_min_fee_rate                         AS cat21MinFeeRate,
  ordpool_stats.cat21_max_fee_rate                         AS cat21MaxFeeRate,

  /* Rune block-level aggregates (with UNCOMMON•GOODS split) */
  ordpool_stats.runes_unique_mints_count                   AS runesUniqueMintsCount,
  ordpool_stats.runes_unique_mints_count_non_uncommon      AS runesUniqueMintsCountNonUncommon,
  ordpool_stats.runes_top_mint_count                       AS runesTopMintCount,
  ordpool_stats.runes_top_mint_count_non_uncommon          AS runesTopMintCountNonUncommon,

  ordpool_stats.runes_most_active_mint                       AS runesMostActiveMint,
  ordpool_stats.runes_most_active_non_uncommon_mint          AS runesMostActiveNonUncommonMint,
  ordpool_stats.brc20_most_active_mint                       AS brc20MostActiveMint,
  ordpool_stats.src20_most_active_mint                       AS src20MostActiveMint,

  ordpool_stats.analyser_version                             AS analyserVersion
`;

/**
 * A text column inside a compact list, whose separators `,` and `|` can also
 * be part of a ticker, a rune symbol or an amount of a deploy, which is free
 * text as well (`"max":"21,090,109.42069"`). The same three characters as
 * `escapeCompactField` in ordpool-parser, `%` first, so that its
 * `compactTo...` functions read the text back unchanged.
 */
const compactText = (column: string): string =>
  `REPLACE(REPLACE(REPLACE(${column}, '%', '%25'), ',', '%2C'), '|', '%7C')`;

/** The activity lists of a block, by the name each has in the database row. */
export type OrdpoolActivityList = 'runeMintActivity' | 'runeEtchAttempts' | 'brc20MintActivity' | 'brc20DeployAttempts'
  | 'src20MintActivity' | 'src20DeployAttempts' | 'cat21MintActivity';

/** A block's stats as the API returns them. */
export interface OrdpoolBlockStats extends OrdpoolStats {
  /** The lists that hold less than the block does because entries could not be read, or whose entries hold less than was inscribed. Absent when every list is complete. */
  incompleteLists?: OrdpoolActivityList[];
}

/**
 * One activity list of a block, read back from its compact text. Every free
 * text in it is escaped, so a comma only ever separates: entries, and in the
 * mint lists (`identifier,count`) also the two halves of an entry.
 *
 * What cannot be read is logged, left out and named in `incomplete`, so that a
 * page can say it, and the block still comes: an
 * entry the parser drops shows as a shorter list, and a list MariaDB cut at
 * `group_concat_max_len` shows by its length, even where the cut falls between
 * two entries. The cut keeps whole characters, so it can end up to three bytes
 * below the limit.
 */
export function readActivityList<T>(height: number, name: OrdpoolActivityList, compact: string | null, commasPerEntry: 1 | 2, parse: (compact: string) => T[], incomplete: Set<OrdpoolActivityList>): T[] {
  const warn = (reason: string): void => {
    incomplete.add(name);
    logger.warn(`Cannot read ${name} of block ${height} completely: ${reason}`, 'Ordpool');
  };
  if (!compact) {
    return [];
  }
  try {
    const list = parse(compact);
    const entries = compact.split(',').length / commasPerEntry;
    if (list.length !== entries) {
      warn(`${list.length} of ${entries} entries are readable`);
    }
    if (Buffer.byteLength(compact) > GROUP_CONCAT_MAX_LEN - 4) {
      warn(`the list reaches the limit of ${GROUP_CONCAT_MAX_LEN} bytes`);
    }
    return list;
  } catch (e) {
    warn(e instanceof Error ? e.message : String(e));
    return [];
  }
}

/**
 * A term of a deploy as its column holds it. A number is stored without the
 * zeros in front of it, which do not change its value but can make it any
 * length. A text that is still longer than the column is cut, and `cut` says so.
 */
export function fitDeployTerm(term: string | undefined, maxLength: number): { value: string | null; cut: boolean } {
  if (term === undefined || term === null) {
    return { value: null, cut: false };
  }
  const value = /^\d+(\.\d*)?$/.test(term) ? term.replace(/^0+(?=\d)/, '') : term;
  // The column counts characters, a string UTF-16 units, of which a character has at most two.
  const kept = [...value.slice(0, 2 * maxLength)].slice(0, maxLength).join('');
  return { value: kept, cut: kept.length < value.length };
}

/**
 * A block's seven activity lists, read only where a block is shown: each is
 * aggregated on its own table, correlated on `blocks.hash`. A row selected
 * without them carries no ordpool stats (`formatDbBlockIntoOrdpoolStats`).
 */
export const ORDPOOL_ACTIVITY_DB_FIELDS = `
  -- Mint Activities and Etch/Deploy Attempts
  -- Each list is aggregated on its own table, correlated on the block hash
  -- (index on \`hash\`). Joining all seven 1:n tables before one GROUP BY would
  -- multiply their rows per block (tens of millions for a busy block).
  -- Ties are ordered by identifier, rows without a count by insertion order.
  -- The deploys are not DISTINCT: a transaction can carry the same deploy twice.
  (SELECT GROUP_CONCAT(DISTINCT CONCAT(rune_mint.identifier, ',',  rune_mint.count)  ORDER BY rune_mint.count DESC, rune_mint.identifier ASC)
     FROM ordpool_stats_rune_mint rune_mint WHERE rune_mint.hash = blocks.hash) AS runeMintActivity,
  (SELECT GROUP_CONCAT(DISTINCT CONCAT(${compactText('brc20_mint.identifier')}, ',', brc20_mint.count) ORDER BY brc20_mint.count DESC, brc20_mint.identifier ASC)
     FROM ordpool_stats_brc20_mint brc20_mint WHERE brc20_mint.hash = blocks.hash) AS brc20MintActivity,
  (SELECT GROUP_CONCAT(DISTINCT CONCAT(${compactText('src20_mint.identifier')}, ',', src20_mint.count) ORDER BY src20_mint.count DESC, src20_mint.identifier ASC)
     FROM ordpool_stats_src20_mint src20_mint WHERE src20_mint.hash = blocks.hash) AS src20MintActivity,

  (SELECT GROUP_CONCAT(
    DISTINCT CONCAT(
      cat21_mint.txid, '|',
      cat21_mint.fee, '|',
      cat21_mint.weight
    ) ORDER BY cat21_mint.id ASC SEPARATOR ','
  ) FROM ordpool_stats_cat21_mint cat21_mint WHERE cat21_mint.hash = blocks.hash) AS cat21MintActivity,

  (SELECT GROUP_CONCAT(
    DISTINCT CONCAT(
      rune_etch.txid,                       '|', --  1
      rune_etch.rune_id,                    '|', --  2
      COALESCE(rune_etch.rune_name, ''),    '|', --  3
      COALESCE(rune_etch.divisibility, ''), '|', --  4
      COALESCE(rune_etch.premine, ''),      '|', --  5
      COALESCE(${compactText('rune_etch.symbol')}, ''), '|', --  6
      COALESCE(rune_etch.cap, ''),          '|', --  7
      COALESCE(rune_etch.amount, ''),       '|', --  8
      COALESCE(rune_etch.offset_start, ''), '|', --  9
      COALESCE(rune_etch.offset_end, ''),   '|', -- 10
      COALESCE(rune_etch.height_start, ''), '|', -- 11
      COALESCE(rune_etch.height_end, ''),   '|', -- 12
      IF(rune_etch.turbo, '1', '')               -- 13
    ) ORDER BY rune_etch.id ASC
  ) FROM ordpool_stats_rune_etch rune_etch WHERE rune_etch.hash = blocks.hash) AS runeEtchAttempts,

  (SELECT GROUP_CONCAT(
    CONCAT(
      COALESCE(brc20_deploy.txid, ''),       '|',
      COALESCE(${compactText('brc20_deploy.ticker')}, ''), '|',
      COALESCE(${compactText('brc20_deploy.max_supply')}, ''), '|',
      COALESCE(${compactText('brc20_deploy.mint_limit')}, ''), '|',
      COALESCE(${compactText('brc20_deploy.decimals')}, '')
    ) ORDER BY brc20_deploy.id ASC
  ) FROM ordpool_stats_brc20_deploy brc20_deploy WHERE brc20_deploy.hash = blocks.hash) AS brc20DeployAttempts,

  (SELECT GROUP_CONCAT(
    CONCAT(
      COALESCE(src20_deploy.txid, ''),       '|',
      COALESCE(${compactText('src20_deploy.ticker')}, ''), '|',
      COALESCE(${compactText('src20_deploy.max_supply')}, ''), '|',
      COALESCE(${compactText('src20_deploy.mint_limit')}, ''), '|',
      COALESCE(${compactText('src20_deploy.decimals')}, '')
    ) ORDER BY src20_deploy.id ASC
  ) FROM ordpool_stats_src20_deploy src20_deploy WHERE src20_deploy.hash = blocks.hash) AS src20DeployAttempts,

  (SELECT COALESCE(MAX(brc20_deploy.terms_cut), 0)
     FROM ordpool_stats_brc20_deploy brc20_deploy WHERE brc20_deploy.hash = blocks.hash) AS brc20DeployTermsCut,
  (SELECT COALESCE(MAX(src20_deploy.terms_cut), 0)
     FROM ordpool_stats_src20_deploy src20_deploy WHERE src20_deploy.hash = blocks.hash) AS src20DeployTermsCut
`;


/**
 * One entry per column on `ordpool_stats`. Drives BOTH directions — INSERT
 * (via `val`) and the SELECT/format-function read path (via `alias` + `set`).
 * Single source of truth for the schema/value mapping; positional drift is
 * architecturally impossible.
 *
 * `placeholder` defaults to '?'. Override for SQL-side transforms like
 * `LEFT(?, 20)` on the most-active-mint columns where the value needs
 * server-side truncation to keep column widths sane.
 */
interface OrdpoolStatColumn {
  col: string;                                     // snake_case DB column
  alias: string;                                   // camelCase SELECT alias / OrdpoolDatabaseBlock field
  placeholder?: string;
  val: (s: OrdpoolStats) => unknown;               // write: read from stats
  set: (target: OrdpoolStats, value: any) => void; // read: assign into stats
}

/** Convert camelCase to snake_case, e.g. `runeMints` → `rune_mints`. */
const camelToSnake = (s: string): string => s.replace(/[A-Z]/g, m => '_' + m.toLowerCase());

/** Capitalise the first character, e.g. `mints` → `Mints`. */
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

const MOST_ACTIVE_MINT_TRUNC = 20;
const TRUNCATED_PLACEHOLDER = `LEFT(?, ${MOST_ACTIVE_MINT_TRUNC})`;

/** Emit one OrdpoolStatColumn per camelCase field, mapping
 *  `field` ↔ `${colPrefix}_${snake_field}` (SQL) ↔ `${aliasPrefix}${PascalField}` (camelCase).
 *  `pick` returns the section object on a stats — typically a top-level key
 *  (`s => s.amounts`) but can drill deeper (`s => s.inscriptions.image`). */
const sectionCols = <Section extends object>(
  colPrefix: string,
  aliasPrefix: string,
  pick: (s: OrdpoolStats) => Section,
  fields: (keyof Section & string)[],
): OrdpoolStatColumn[] =>
  fields.map(f => ({
    col:   `${colPrefix}_${camelToSnake(f)}`,
    alias: aliasPrefix + cap(f),
    val:   s => (pick(s) as any)[f],
    set:   (t, v) => { (pick(t) as any)[f] = v; },
  }));

/** All 8 fields of an InscriptionSizeAggregate. Used 4× — global + per-bucket. */
const INSCRIPTION_SIZE_FIELDS: (keyof InscriptionSizeAggregate)[] = [
  'totalEnvelopeSize', 'totalContentSize',
  'largestEnvelopeSize', 'largestContentSize',
  'largestEnvelopeInscriptionId', 'largestContentInscriptionId',
  'averageEnvelopeSize', 'averageContentSize',
];

/**
 * Emit the 8 OrdpoolStatColumn entries for one InscriptionSizeAggregate
 * group (totals, largests + their inscription IDs, averages). Used 4×: once
 * for the global aggregate and once per content-type bucket.
 *
 * @param colPrefix   - SQL column prefix, e.g. `'inscriptions_image'`.
 * @param aliasPrefix - camelCase alias prefix, e.g. `'inscriptionsImage'`.
 * @param pick        - Pick the aggregate to read/write inside an
 *                      OrdpoolStats, e.g. `s => s.inscriptions.image`.
 */
const inscriptionSizeCols = (
  colPrefix: string,
  aliasPrefix: string,
  pick: (s: OrdpoolStats) => InscriptionSizeAggregate,
): OrdpoolStatColumn[] =>
  sectionCols(colPrefix, aliasPrefix, pick, INSCRIPTION_SIZE_FIELDS);

/**
 * Build a column entry whose placeholder is `LEFT(?, 20)` so MariaDB
 * truncates the value server-side. Used for the `*_most_active_mint` columns
 * that hold a ticker.
 */
const truncatedMostActive = (
  col: string,
  alias: string,
  val: (s: OrdpoolStats) => unknown,
  set: (t: OrdpoolStats, v: any) => void,
): OrdpoolStatColumn => ({ col, alias, placeholder: TRUNCATED_PLACEHOLDER, val, set });

export const ORDPOOL_STATS_COLUMNS: OrdpoolStatColumn[] = [
  ...sectionCols('amounts', 'amounts', s => s.amounts, [
    'atomical', 'atomicalMint', 'atomicalUpdate',
    'atomicalImage', 'atomicalText', 'atomicalJson',
    'counterparty', 'stamp', 'stampImage', 'stampText', 'stampJson', 'src721', 'src101',
    'cat21', 'cat21Mint',
    'inscription', 'inscriptionMint', 'inscriptionImage', 'inscriptionText', 'inscriptionJson',
    'rune', 'runeEtch', 'runeMint', 'runeCenotaph',
    'brc20', 'brc20Deploy', 'brc20Mint', 'brc20Transfer',
    'src20', 'src20Deploy', 'src20Mint', 'src20Transfer',
    'alkanes',
  ]),
  ...sectionCols('fees', 'fees', s => s.fees, [
    'runeMints', 'nonUncommonRuneMints', 'brc20Mints', 'src20Mints',
    'cat21Mints', 'atomicals', 'inscriptionMints',
    'inscriptionImageMints', 'inscriptionTextMints', 'inscriptionJsonMints',
  ]),
  ...inscriptionSizeCols('inscriptions',       'inscriptions',      s => s.inscriptions),
  ...inscriptionSizeCols('inscriptions_image', 'inscriptionsImage', s => s.inscriptions.image),
  ...inscriptionSizeCols('inscriptions_text',  'inscriptionsText',  s => s.inscriptions.text),
  ...inscriptionSizeCols('inscriptions_json',  'inscriptionsJson',  s => s.inscriptions.json),
  ...sectionCols('inscriptions', 'inscriptions', s => s.inscriptions, [
    'brotliCount', 'gzipCount', 'compressedEnvelopeBytes',
  ]),
  ...sectionCols('cat21', 'cat21', s => s.cat21, [
    'genesisCount', 'avgFeeRate', 'minFeeRate', 'maxFeeRate',
  ]),
  ...sectionCols('runes', 'runes', s => s.runes, [
    'uniqueMintsCount', 'uniqueMintsCountNonUncommon', 'topMintCount', 'topMintCountNonUncommon',
  ]),
  // A rune id always fits its column whole; cut, two of them could look the same.
  {
    col: 'runes_most_active_mint', alias: 'runesMostActiveMint',
    val: s => s.runes.mostActiveMint, set: (t, v) => { t.runes.mostActiveMint = v; },
  },
  {
    col: 'runes_most_active_non_uncommon_mint', alias: 'runesMostActiveNonUncommonMint',
    val: s => s.runes.mostActiveNonUncommonMint, set: (t, v) => { t.runes.mostActiveNonUncommonMint = v; },
  },
  truncatedMostActive('brc20_most_active_mint',              'brc20MostActiveMint',
              s => s.brc20.mostActiveMint,              (t, v) => { t.brc20.mostActiveMint = v; }),
  truncatedMostActive('src20_most_active_mint',              'src20MostActiveMint',
              s => s.src20.mostActiveMint,              (t, v) => { t.src20.mostActiveMint = v; }),
  // analyser_version doubles as the "is this row populated?" sentinel —
  // formatDbBlockIntoOrdpoolStats returns undefined when it's 0.
  {
    col: 'analyser_version', alias: 'analyserVersion',
    val: s => s.version,
    set: (t, v) => { t.version = v; },
  },
];

// Static parts of the INSERT — column list, placeholder list, and the SQL
// string itself. Computed once at module load. Per-call work in
// saveBlockOrdpoolStatsInDatabase is reduced to one .map() over the spec
// to materialise the param values.
const ORDPOOL_STATS_INSERT_SQL = (() => {
  const cols = ['hash', 'height', ...ORDPOOL_STATS_COLUMNS.map(c => c.col)];
  const phs  = ['?',    '?',     ...ORDPOOL_STATS_COLUMNS.map(c => c.placeholder ?? '?')];
  const updates = cols.slice(1).map(c => `${c} = VALUES(${c})`);
  return `INSERT INTO ordpool_stats(${cols.join(', ')}) VALUES (${phs.join(', ')}) ON DUPLICATE KEY UPDATE ${updates.join(', ')}`;
})();

/** The tables with several rows per block, all written together with its `ordpool_stats` row. */
export const ORDPOOL_SATELLITE_TABLES = [
  'ordpool_stats_rune_mint',
  'ordpool_stats_brc20_mint',
  'ordpool_stats_src20_mint',
  'ordpool_stats_cat21_mint',
  'ordpool_stats_rune_etch',
  'ordpool_stats_brc20_deploy',
  'ordpool_stats_src20_deploy',
  'ordpool_stats_atomical_op',
  'ordpool_stats_counterparty',
] as const;


class OrdpoolBlocksRepository {
  /**
   * Save indexed block data in the database, all tables in one transaction.
   * A block that is already stored is replaced as a whole.
   */
  public async saveBlockOrdpoolStatsInDatabase(block: {
    id: string,
    height: number,
    extras: {
      ordpoolStats: OrdpoolStats
    }
  }): Promise<void> {

    if (!block.extras.ordpoolStats) {
      return;
    }

    try {

      const stats = block.extras.ordpoolStats;
      await DB.$transaction((query) => this.writeBlockOrdpoolStats(query, block.id, block.height, stats));

      logger.debug(`$saveBlockOrdpoolStatsInDatabase() - Block ${block.height} successfully stored!`, 'Ordpool');

    } catch (e: any) {
      logger.err('Cannot save indexed block into ordpool_stats. Reason: ' + (e instanceof Error ? e.message : e), 'Ordpool');
      throw e;
    }
  }

  /** Writes the stats of one block into all their tables, in the transaction `query` belongs to. */
  public async writeBlockOrdpoolStats(query: TransactionQuery, hash: string, height: number, stats: OrdpoolStats): Promise<void> {
    // SQL is precomputed at module load; per-call work is just materialising
    // the param values. Positional alignment is preserved because both
    // the SQL and the params iterate ORDPOOL_STATS_COLUMNS in the same order.
    const params = [hash, height, ...ORDPOOL_STATS_COLUMNS.map(c => c.val(stats))];

    // The row of ordpool_stats comes first: its lock lets a second writer
    // of the same block wait until this one is through.
    await query(ORDPOOL_STATS_INSERT_SQL, params);
    await this.clearTokenActivity(query, hash);
    await this.saveTokenActivity(query, hash, height, stats);
  }

  /**
   * Removes what the satellite tables hold for a block, so that an entry the
   * analyser no longer finds does not stay behind. Only tables that hold rows
   * get a DELETE: for a hash without rows it would lock the gap between its
   * neighbours, and two new blocks written at the same time could wait for
   * each other.
   */
  private async clearTokenActivity(query: TransactionQuery, hash: string): Promise<void> {
    for (const table of ORDPOOL_SATELLITE_TABLES) {
      const rows = await query<RowDataPacket[]>(`SELECT 1 FROM ${table} WHERE hash = ? LIMIT 1`, [hash]);
      if (rows.length) {
        await query(`DELETE FROM ${table} WHERE hash = ?`, [hash]);
      }
    }
  }

  /**
   * Build the OrdpoolStats object the frontend consumes from a joined
   * blocks + ordpool_stats + satellite-tables row. Returns `undefined`
   * when `analyser_version` is 0 — the marker for "block exists but
   * ordpool hasn't indexed it yet" (every column is at its default
   * value, no real signal to show).
   *
   * @param dbBlk - One row from BlocksRepository's ordpool-aware SELECT.
   * @returns Populated OrdpoolStats, or undefined for unindexed blocks.
   */
  public formatDbBlockIntoOrdpoolStats(dbBlk: OrdpoolDatabaseBlock): OrdpoolBlockStats | undefined {

    if (!dbBlk.analyserVersion) {
      return undefined;
    }
    // A row read without ORDPOOL_ACTIVITY_DB_FIELDS knows nothing about the
    // block's activity lists; empty lists would claim there was none.
    if (!('runeMintActivity' in dbBlk)) {
      return undefined;
    }

    // Apply the spec: every ordpool_stats column → corresponding OrdpoolStats
    // field via the column's `set` function. Same source of truth as INSERT.
    const result: OrdpoolBlockStats = getEmptyStats();
    const dbBlkAny = dbBlk as unknown as Record<string, unknown>;
    for (const c of ORDPOOL_STATS_COLUMNS) {
      c.set(result, dbBlkAny[c.alias]);
    }

    // Satellite GROUP_CONCAT'd fields aren't part of the per-column spec
    // (they aggregate JOIN'd rows from sibling tables). Wire them in
    // separately via the existing compactor helpers.
    const { height } = dbBlk;
    const incomplete = new Set<OrdpoolActivityList>();
    result.runes.runeMintActivity     = readActivityList(height, 'runeMintActivity', dbBlk.runeMintActivity, 2, compactToMintActivity, incomplete);
    result.runes.runeEtchAttempts     = readActivityList(height, 'runeEtchAttempts', dbBlk.runeEtchAttempts, 1, compactToRuneEtchAttempts, incomplete);
    result.brc20.brc20MintActivity    = readActivityList(height, 'brc20MintActivity', dbBlk.brc20MintActivity, 2, compactToMintActivity, incomplete);
    result.brc20.brc20DeployAttempts  = readActivityList(height, 'brc20DeployAttempts', dbBlk.brc20DeployAttempts, 1, compactToBrc20DeployAttempts, incomplete);
    result.src20.src20MintActivity    = readActivityList(height, 'src20MintActivity', dbBlk.src20MintActivity, 2, compactToMintActivity, incomplete);
    result.src20.src20DeployAttempts  = readActivityList(height, 'src20DeployAttempts', dbBlk.src20DeployAttempts, 1, compactToSrc20DeployAttempts, incomplete);
    result.cat21.minimalCat21MintActivity = readActivityList(height, 'cat21MintActivity', dbBlk.cat21MintActivity, 1, compactToMinimalCat21Mints, incomplete);

    if (dbBlk.brc20DeployTermsCut) {
      incomplete.add('brc20DeployAttempts');
    }
    if (dbBlk.src20DeployTermsCut) {
      incomplete.add('src20DeployAttempts');
    }

    if (incomplete.size) {
      result.incompleteLists = [...incomplete];
    }

    // atomicals.atomicalOps and counterparty.counterpartyMessages stay empty
    // here. Block-detail responses skip the per-row satellite arrays;
    // /api/v1/ordpool/statistics/atomical-ops and …/counterparty-messages
    // query the satellite tables directly via GROUP BY.

    return result;
  }

  /**
   * Inserts generic mint activity data in batches into the database.
   * A ticker is truncated to 20 chars. A rune id is stored whole: cut, two
   * different ids could collide in the unique key.
   *
   * WARNING: Avoid setting the `batchSize` too high. A very large batch size may cause:
   * - Queries exceeding `max_allowed_packet` size in MySQL.
   * - Performance bottlenecks due to a single large insert operation.
   *
   * @param tableName - The target table name.
   * @param data - The data to insert, as an array of rows.
   * @param batchSize - Number of rows to include in a single batch (default: 100).
   */
  async batchInsertMintActivity(
    query: TransactionQuery,
    tableName: 'ordpool_stats_rune_mint' | 'ordpool_stats_brc20_mint' | 'ordpool_stats_src20_mint',
    data: { hash: string; height: number; identifier: string; count: number }[],
    batchSize = 100
  ): Promise<void> {
    const withKey = tableName !== 'ordpool_stats_rune_mint';
    for (let i = 0; i < data.length; i += batchSize) {
      const batch = data.slice(i, i + batchSize);
      // `ticker_key` is what makes two spellings the same token ("ordi" and
      // "ORDI"); a second row for it is an error, never an overwrite.
      const columns = ['hash', 'height', 'identifier', 'count', ...(withKey ? ['ticker_key'] : [])];
      const values = batch.map(() => withKey ? '(?, ?, LEFT(?, 20), ?, ?)' : '(?, ?, ?, ?)').join(', ');
      const params = batch.flatMap(row => [row.hash, row.height, row.identifier, row.count, ...(withKey ? [tickerKey(row.identifier)] : [])]);

      await query(`INSERT INTO ${tableName} (${columns.join(', ')}) VALUES ${values}`, params);
    }
  }

  /**
   * Inserts the BRC-20 or SRC-20 deploys of a block in batches, in the order of
   * the list. The block's old rows are gone by then, so a second row for one key
   * is an error, never an overwrite.
   */
  private async batchInsertDeploys(
    query: TransactionQuery,
    tableName: 'ordpool_stats_brc20_deploy' | 'ordpool_stats_src20_deploy',
    hash: string,
    height: number,
    deploys: (Brc20DeployAttempt | Src20DeployAttempt)[],
    batchSize = 100
  ): Promise<void> {
    const deploysOfTx = new Map<string, number>();
    const rows = deploys.map(({ txId, ticker, maxSupply, mintLimit, decimals }) => {
      const deployIndex = deploysOfTx.get(txId) ?? 0;
      deploysOfTx.set(txId, deployIndex + 1);
      const terms = [fitDeployTerm(maxSupply, 50), fitDeployTerm(mintLimit, 50), fitDeployTerm(decimals, 5)];
      return [hash, height, txId ?? null, ticker ?? null, ...terms.map((t) => t.value), deployIndex, terms.some((t) => t.cut)];
    });
    for (let i = 0; i < rows.length; i += batchSize) {
      const batch = rows.slice(i, i + batchSize);
      await query(
        `INSERT INTO ${tableName} (hash, height, txid, ticker, max_supply, mint_limit, decimals, deploy_index, terms_cut)
         VALUES ${batch.map(() => '(?, ?, ?, LEFT(?, 20), ?, ?, ?, ?, ?)').join(', ')}`,
        batch.flat());
    }
  }

  /**
   * Batch inserts CAT-21 mint activities into the database.
   *
   * WARNING: Avoid setting the `batchSize` too high. A very large batch size may cause:
   * - Queries exceeding `max_allowed_packet` size in MySQL.
   * - Performance bottlenecks due to a single large insert operation.
   *
   * @param mints - Array of Cat21Mint objects to insert.
   * @param batchSize - Number of rows to include in a single batch (default: 100).
   */
  async batchInsertCat21MintActivity(
    query: TransactionQuery,
    mints: Cat21Mint[],
    batchSize: number = 100
  ): Promise<void> {
    for (let i = 0; i < mints.length; i += batchSize) {

      const batch = mints.slice(i, i + batchSize);
      const values = batch.map(() => `(?, ?, ?, ?, ?, ?, FROM_UNIXTIME(?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).join(', ');

      const params = batch.flatMap((mint) => {
        const { blockId, blockHeight, transactionId, txIndex, number, feeRate, blockTime, fee, size, weight, value, sat, firstOwner, traits } = mint;
        const { catColors, backgroundColors, glassesColors } = traitsToCompactColors(traits);

        return [
          blockId,
          blockHeight,
          transactionId,
          txIndex,
          number ?? null,
          feeRate,
          blockTime,
          fee,
          size,
          weight,
          value,
          sat ?? null,
          firstOwner,
          traits.genesis,
          catColors,
          traits.gender,
          traits.designIndex,
          traits.designPose,
          traits.designExpression,
          traits.designPattern,
          traits.designFacing,
          traits.laserEyes,
          traits.background,
          backgroundColors,
          traits.crown,
          traits.glasses,
          glassesColors,
        ];
      });

      const sql = `
        INSERT INTO ordpool_stats_cat21_mint (
          hash, height, txid, tx_index, number, fee_rate, block_time,
          fee, size, weight, value, sat, first_owner,
          genesis, cat_colors, gender, design_index, design_pose,
          design_expression, design_pattern, design_facing,
          laser_eyes, background, background_colors, crown, glasses, glasses_colors
        )
        VALUES ${values}
        ON DUPLICATE KEY UPDATE
          number = VALUES(number),
          fee_rate = VALUES(fee_rate),
          block_time = VALUES(block_time),
          fee = VALUES(fee),
          size = VALUES(size),
          weight = VALUES(weight),
          value = VALUES(value),
          sat = VALUES(sat),
          first_owner = VALUES(first_owner),
          genesis = VALUES(genesis),
          cat_colors = VALUES(cat_colors),
          gender = VALUES(gender),
          design_index = VALUES(design_index),
          design_pose = VALUES(design_pose),
          design_expression = VALUES(design_expression),
          design_pattern = VALUES(design_pattern),
          design_facing = VALUES(design_facing),
          laser_eyes = VALUES(laser_eyes),
          background = VALUES(background),
          background_colors = VALUES(background_colors),
          crown = VALUES(crown),
          glasses = VALUES(glasses),
          glasses_colors = VALUES(glasses_colors)
      `;

      await query(sql, params);
    }
  }

  /**
   * Save mints, etchings and deployments into ordpool_stats_* tables.
   * @param query - Runs a statement in the transaction the block is stored in.
   * @param hash - The block hash.
   * @param height - The block height.
   * @param stats - The OrdpoolStats object containing the statistics to save.
   */
  async saveTokenActivity(query: TransactionQuery, hash: string, height: number, stats: OrdpoolStats): Promise<void> {

    // Store Rune Mint Activity in Batches
    await this.batchInsertMintActivity(query, 'ordpool_stats_rune_mint',
      stats.runes.runeMintActivity
        .map(([identifier, count]) => ({
          hash,
          height,
          identifier,
          count
        }))
    );

    // Store BRC-20 Mint Activity in Batches
    await this.batchInsertMintActivity(query, 'ordpool_stats_brc20_mint',
      stats.brc20.brc20MintActivity
        .map(([identifier, count]) => ({
          hash,
          height,
          identifier,
          count
        }))
    );

    // Store SRC-20 Mint Activity in Batches
    await this.batchInsertMintActivity(query, 'ordpool_stats_src20_mint',
      stats.src20.src20MintActivity
        .map(([identifier, count]) => ({
          hash,
          height,
          identifier,
          count
        }))
    );

    // 😻 Store CAT-21 Mint Activity in Batches
    // should be always defined, for data from the analyser
    if (stats.cat21.cat21MintActivity) {
      await this.batchInsertCat21MintActivity(query, stats.cat21.cat21MintActivity);
    }

    // Insert Rune Etch Attempts
    for (const {
      txId,                 //  1
      runeId,               //  2
      runeName,             //  3
      divisibility,         //  4
      premine,              //  5
      symbol,               //  6
      cap,                  //  7
      amount,               //  8
      offsetStart,          //  9
      offsetEnd,            // 10
      heightStart,          // 11
      heightEnd,            // 12
      turbo                 // 13
    } of stats.runes.runeEtchAttempts) {
      await query(
        `INSERT INTO ordpool_stats_rune_etch (
            hash,
            height,
            txid,           --  1
            rune_id,        --  2
            rune_name,      --  3
            divisibility,   --  4
            premine,        --  5
            symbol,         --  6
            cap,            --  7
            amount,         --  8
            offset_start,   --  9
            offset_end,     -- 10
            height_start,   -- 11
            height_end,     -- 12
            turbo           -- 13
          ) VALUES (
            ?,              --  height
            ?,              --  hash
            ?,              --  1 (txid)
            ?,              --  2 (rune_id)
            LEFT(?, 60),    --  3 (rune_name)
            ?,              --  4 (divisibility)
            ?,              --  5 (premine)
            LEFT(?, 10),    --  6 (symbol)
            ?,              --  7 (cap)
            ?,              --  8 (amount)
            ?,              --  9 (offset_start)
            ?,              -- 10 (offset_end)
            ?,              -- 11 (height_start)
            ?,              -- 12 (height_end)
            ?               -- 13 (turbo)
          )
          ON DUPLICATE KEY UPDATE
            txid = VALUES(txid),                 --  1
            rune_name = VALUES(rune_name),       --  3
            divisibility = VALUES(divisibility), --  4
            premine = VALUES(premine),           --  5
            symbol = VALUES(symbol),             --  6
            cap = VALUES(cap),                   --  7
            amount = VALUES(amount),             --  8
            offset_start = VALUES(offset_start), --  9
            offset_end = VALUES(offset_end),     -- 10
            height_start = VALUES(height_start), -- 11
            height_end = VALUES(height_end),     -- 12
            turbo = VALUES(turbo)                -- 13
          `,
        [
          hash,
          height,
          txId ?? null,
          runeId ?? null,
          runeName ?? null,
          sanitizeU8(divisibility),
          sanitizeU128(premine),
          symbol ?? null,
          sanitizeU128(cap),
          sanitizeU128(amount),
          sanitizeU64(offsetStart),
          sanitizeU64(offsetEnd),
          sanitizeU64(heightStart),
          sanitizeU64(heightEnd),
          turbo ?? null,
        ]
      );
    }

    await this.batchInsertDeploys(query, 'ordpool_stats_brc20_deploy', hash, height, stats.brc20.brc20DeployAttempts);
    await this.batchInsertDeploys(query, 'ordpool_stats_src20_deploy', hash, height, stats.src20.src20DeployAttempts);

    // Insert Atomical operations (mint / update / FT UTXO transfer) into the
    // satellite table. Stored values are the raw single- or multi-letter
    // opcodes from the witness envelope; the consumer maps to display labels
    // via ordpool-parser's ATOMICAL_OPERATION_LABELS.
    for (const { txId, operation, ticker } of stats.atomicals.atomicalOps) {
      await query(
        `INSERT INTO ordpool_stats_atomical_op (hash, height, txid, operation, ticker)
         VALUES (?, ?, ?, ?, LEFT(?, 40))
         ON DUPLICATE KEY UPDATE ticker = VALUES(ticker)`,
        [hash, height, txId, operation, ticker ?? null]
      );
    }

    // Insert Counterparty messages into the satellite table. One row per
    // counterparty tx, capturing message_type for per-message-type charts.
    for (const { txId, messageType, messageTypeId } of stats.counterparty.counterpartyMessages) {
      await query(
        `INSERT INTO ordpool_stats_counterparty (hash, height, txid, message_type, message_type_id)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           message_type = VALUES(message_type),
           message_type_id = VALUES(message_type_id)`,
        [hash, height, txId, messageType, messageTypeId]
      );
    }
  }

  /**
   * Retrieves the lowest block from the `blocks` table (starting from a given height)
   * that does not have corresponding data in the `ordpool_stats` table.
   *
   * This code is not used at the moment!
   *
   * @param startHeight - The height to start searching from.
   * @returns A promise that resolves to the block information of the first block
   * without stats, or `null` if all blocks have stats.
   */
  async getLowestBlockWithoutOrdpoolStats(startHeight: number): Promise<{
    id: string;
    height: number;
    timestamp: number;
  } | null> {

    const [row] = await DB.query(
      `SELECT
        hash,
        height,
        UNIX_TIMESTAMP(blockTimestamp) as timestamp
      FROM blocks
      WHERE height >= ?
      AND stale = 0
      AND NOT EXISTS (
        SELECT 1 FROM ordpool_stats WHERE ordpool_stats.hash = blocks.hash
      )
      ORDER BY height ASC
      LIMIT 1
      `,
      [startHeight]
    ) as any;

    if (!row.length) {
      return null;
    }

    const [result] = row;

    return {
      id: result.hash,
      height: result.height,
      timestamp: result.timestamp
    };
  }

  /**
   * Retrieves a batch of blocks (starting from a given height)
   * that do not have corresponding entries in the `ordpool_stats` table.
   *
   * Blocks are ordered by height in ascending order (oldest first).
   *
   * @param startHeight - The height to start scanning from.
   * @param batchSize - The maximum number of blocks to return.
   * @returns A list of blocks that are missing ordpool stats.
   */
  async getBlocksWithoutOrdpoolStatsInRange(
    startHeight: number,
    batchSize: number
  ): Promise<
    {
      id: string;
      height: number;
      timestamp: number;
      txCount: number;
    }[]
  > {
    const [rows] = await DB.query(
      `
      SELECT
        hash,
        height,
        UNIX_TIMESTAMP(blockTimestamp) AS timestamp,
        tx_count
      FROM blocks
      WHERE height >= ?
        AND stale = 0
        AND NOT EXISTS (
          SELECT 1 FROM ordpool_stats WHERE ordpool_stats.hash = blocks.hash
        )
        AND NOT EXISTS (
          SELECT 1 FROM ordpool_stats_skipped WHERE ordpool_stats_skipped.height = blocks.height
        )
      ORDER BY height ASC
      LIMIT ?
      `,
      [startHeight, batchSize]
    ) as any;

    return rows.map((row: any) => ({
      id: row.hash,
      height: row.height,
      timestamp: row.timestamp,
      txCount: row.tx_count,
    }));
  }

  /**
   * Highest block height with a row in `ordpool_stats`, or `null` when the
   * stats table is empty. The indexer processes ASC from `firstStatsHeight`,
   * so this is the indexer's frontier. Read by /health/indexer-progress.
   *
   * Cached because the public route is unauthenticated and a naive caller
   * (or attacker) could otherwise hammer this MAX-over-JOIN once per HTTP
   * request. The frontier moves at indexer rate (a few blocks per minute
   * at most), so a 30s TTL is well within "live enough" for the heartbeat
   * script and the stats-page banner.
   */
  async getMaxStatsHeight(): Promise<number | null> {
    return this.getCachedOrFetch('maxStatsHeight', async () => {
      const [rows] = await DB.query(
        `SELECT MAX(b.height) AS h FROM ordpool_stats s JOIN blocks b ON b.hash = s.hash`
      ) as any;
      const h = rows[0]?.h;
      return h === null || h === undefined ? null : Number(h);
    });
  }

  /**
   * Count of blocks at or above `startHeight` that still need ordpool stats
   * (no row in `ordpool_stats`, not in `ordpool_stats_skipped`). Read by
   * /health/indexer-progress.
   *
   * Computed by arithmetic over three table-level COUNTs:
   *
   *   pendingCount = eligibleBlocks - processedBlocks - skippedBlocks
   *
   * eligibleBlocks counts `blocks` rows at or above `startHeight` via the
   * height index. processedBlocks and skippedBlocks are full table-level
   * COUNTs of `ordpool_stats` / `ordpool_stats_skipped`; both tables only
   * ever contain rows for heights at or above `firstStatsHeight` by
   * indexer construction, so a JOIN against `blocks.height` would be
   * redundant work.
   *
   * The cache is keyed by startHeight so callers passing different
   * thresholds don't collide; in practice only one is ever used.
   */
  async getPendingStatsCount(startHeight: number): Promise<number> {
    return this.getCachedOrFetch(`pendingStatsCount:${startHeight}`, async () => {
      const [rows] = await DB.query(
        `SELECT
           (SELECT COUNT(*) FROM blocks WHERE height >= ? AND stale = 0) AS eligible,
           (SELECT COUNT(*) FROM ordpool_stats)            AS processed,
           (SELECT COUNT(*) FROM ordpool_stats_skipped)    AS skipped`,
        [startHeight]
      ) as any;
      const r = rows[0] || {};
      return Math.max(0, Number(r.eligible ?? 0) - Number(r.processed ?? 0) - Number(r.skipped ?? 0));
    });
  }

  /**
   * Lightweight in-memory TTL cache + single-flight gate for
   * /health/indexer-progress's slow components. Two HTTP requests that
   * arrive on a cold cache share the same DB roundtrip; subsequent
   * requests within the TTL get the cached value instantly. The cache
   * lives in this Node process only — the indexer's primary purpose
   * (writing blocks into ordpool_stats) is unaffected.
   */
  // 120s exceeds the frontend's 60s IndexerProgressService poll interval,
  // so consecutive polls hit the cache instead of fragmenting around the
  // TTL boundary. Freshness cost: at most a couple of blocks of staleness
  // for frontierHeight / pendingCount, well below user-perceptible.
  private static readonly STATS_CACHE_TTL_MS = 120_000;
  private statsCache: Map<string, { value: unknown; expiresAt: number }> = new Map();
  private statsInflight: Map<string, Promise<unknown>> = new Map();

  private async getCachedOrFetch<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const cached = this.statsCache.get(key);
    if (cached && cached.expiresAt > now) {
      return cached.value as T;
    }
    const inflight = this.statsInflight.get(key);
    if (inflight) {
      return inflight as Promise<T>;
    }
    const promise = (async () => {
      try {
        const value = await fetcher();
        this.statsCache.set(key, {
          value,
          expiresAt: Date.now() + OrdpoolBlocksRepository.STATS_CACHE_TTL_MS,
        });
        return value;
      } finally {
        this.statsInflight.delete(key);
      }
    })();
    this.statsInflight.set(key, promise);
    return promise;
  }
}


export default new OrdpoolBlocksRepository();
