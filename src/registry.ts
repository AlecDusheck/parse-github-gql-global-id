/** Registry of every GitHub GraphQL type that has a global node ID. */

import metadata from './global-id-metadata.json' with { type: 'json' };

/**
 * A node ID payload layout: `[scope, ...fieldNames]`.
 *
 * The scope is GitHub's internal name for the layout; it is not transmitted,
 * but it distinguishes templates that carry the same field names.
 */
export type GlobalIdTemplate = ReadonlyArray<string>;

/** Everything known about one node ID type. */
export interface GlobalIdTypeMetadata {
  /** The node ID prefix, without the `_` delimiter, e.g. `PRRC`. */
  readonly prefix: string;
  /** Layouts, indexed by the template index stored in the payload. */
  readonly templates: ReadonlyArray<GlobalIdTemplate>;
}

/** Every GraphQL type name that has a node ID. */
export type GlobalIdTypeName = keyof typeof metadata;

/** Node ID metadata for every type, keyed by GraphQL type name. */
export const GLOBAL_ID_METADATA: Readonly<Record<GlobalIdTypeName, GlobalIdTypeMetadata>> = metadata;

/** Lookup from node ID prefix to GraphQL type name. */
export const TYPE_NAME_BY_PREFIX: Readonly<Record<string, GlobalIdTypeName>> = Object.freeze(
  Object.fromEntries(
    Object.entries(GLOBAL_ID_METADATA).map(([type, meta]) => [meta.prefix, type as GlobalIdTypeName]),
  ),
);
