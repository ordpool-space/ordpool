/**
 * One row of a binding mapping between a foreign source of truth (ord, an
 * OpenTimestamps calendar, OPI) and ordpool. The same rows live as tables in
 * the repo's `docs/<area>-mapping.md`; the package's mapping-doc-sync spec
 * fails when doc and code table disagree, and every row names the spec that
 * runs it through the production code.
 */
export type MappingStatus =
  /** Our code does what the source prescribes. */
  | 'match'
  /** A recorded, maintainer-approved deviation. Its test pins today's behaviour. */
  | 'deliberate'
  /** The variant is not modelled (ordpool v2 is mainnet-only). */
  | 'n/a';

export interface MappingRow {
  /** Row id as in the doc, e.g. `FLD-10`. */
  id: string;
  /** The decisive value of the row, compared verbatim with the doc's Value column. */
  value: string;
  status: MappingStatus;
  /** Deviation-list id(s) this row resolves or records (`B-01`), or `-`. */
  ref: string;
  /** Repo-relative path of the contract spec; a test title in it starts with the row id. */
  test: string;
}

/** A doc and the rows of it whose Test lives in this package, in doc order. */
export interface MappingArea {
  name: string;
  /** Repo-relative path of the binding mapping doc. */
  doc: string;
  rows: readonly MappingRow[];
}
