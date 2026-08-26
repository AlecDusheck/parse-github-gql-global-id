/**
 * Encode and decode GitHub GraphQL global node IDs.
 *
 * Next IDs are `PREFIX_ + base64url(msgpack([templateIndex, ...values]))`: the
 * prefix names the GraphQL type and the template names each value, so
 * `I_kwDOAJy2Ks4A47jA` is an Issue with a `repo_id` and an `issue_id`.
 * Legacy IDs are `base64("0<len>:<Type><id>")`.
 */

import { MsgpackError, packArray, unpackArray, type MsgpackValue } from './msgpack.js';
import {
  GLOBAL_ID_METADATA,
  TYPE_NAME_BY_PREFIX,
  type GlobalIdTemplate,
  type GlobalIdTypeMetadata,
  type GlobalIdTypeName,
} from './registry.js';

export {
  GLOBAL_ID_METADATA,
  TYPE_NAME_BY_PREFIX,
  MsgpackError,
  type GlobalIdTemplate,
  type GlobalIdTypeMetadata,
  type GlobalIdTypeName,
};

/** Metadata plus the GraphQL type name it is registered under. */
export interface ResolvedTypeMetadata extends GlobalIdTypeMetadata {
  readonly type: GlobalIdTypeName;
}

/** A value carried by a node ID: a database ID, a name, an OID, or null. */
export type GlobalIdValue = MsgpackValue;

/** Thrown when a node ID is malformed or references an unknown type. */
export class NodeIdError extends Error {
  override readonly name = 'NodeIdError';
}

const DELIMITER = '_';

// --- base64url ---

const toBase64Url = (bytes: Uint8Array): string => {
  let b64: string;
  if (typeof Buffer !== 'undefined') {
    b64 = Buffer.from(bytes).toString('base64');
  } else {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    b64 = btoa(binary);
  }
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const fromBase64Url = (str: string): Uint8Array => {
  const standard = str.replace(/-/g, '+').replace(/_/g, '/');
  const padded = standard + '='.repeat((4 - (standard.length % 4)) % 4);
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(padded, 'base64'));
  }
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
};

// --- registry lookups ---

/** Metadata for a GraphQL type name or a node ID prefix, or `null` if unregistered. */
export const getTypeMetadata = (typeNameOrPrefix: string): ResolvedTypeMetadata | null => {
  const type = TYPE_NAME_BY_PREFIX[typeNameOrPrefix] ?? (typeNameOrPrefix as GlobalIdTypeName);
  const metadata = GLOBAL_ID_METADATA[type];
  return metadata ? { type, ...metadata } : null;
};

const requireMetadata = (typeNameOrPrefix: string): ResolvedTypeMetadata => {
  const metadata = getTypeMetadata(typeNameOrPrefix);
  if (!metadata) throw new NodeIdError(`Unknown node ID type: ${typeNameOrPrefix}`);
  return metadata;
};

// --- decoding ---

/** A decoded next-format node ID. */
export interface DecodedNodeId {
  readonly format: 'next';
  /** The literal prefix, including the delimiter, e.g. `"PRRC_"`. */
  readonly prefix: string;
  /** The GraphQL type name, or `null` for an unregistered prefix. */
  readonly typeName: GlobalIdTypeName | null;
  /** Which of the type's templates the payload uses. */
  readonly templateIndex: number;
  /** The template's scope name, or `null` if the template is unknown. */
  readonly scope: string | null;
  /** Payload values keyed by template field name. Empty if the template is unknown. */
  readonly fields: Readonly<Record<string, GlobalIdValue>>;
  /** Payload values in wire order, excluding the template index. */
  readonly values: ReadonlyArray<GlobalIdValue>;
  /** The object's own ID — always the last value. */
  readonly id: GlobalIdValue;
}

/** A decoded legacy (Relay) node ID. */
export interface DecodedLegacyNodeId {
  readonly format: 'legacy';
  readonly typeName: string;
  /** Legacy IDs carry their ID as an opaque string. */
  readonly id: string;
}

/** Whether an ID uses the next format. Legacy IDs never contain a `_`. */
export const isNextNodeId = (nodeId: string): boolean => nodeId.includes(DELIMITER);

/** Whether an ID uses the legacy (Relay) format. */
export const isLegacyNodeId = (nodeId: string): boolean => !isNextNodeId(nodeId);

/** Decodes a next-format node ID. Throws {@link NodeIdError} on malformed input. */
export const decodeNodeId = (nodeId: string): DecodedNodeId => {
  // GitHub tolerates IDs wrapped in quotes, so we do too.
  const trimmed = nodeId.trim().replace(/^"(.*)"$/, '$1');
  const delimiterIdx = trimmed.indexOf(DELIMITER);
  if (delimiterIdx === -1) throw new NodeIdError('Invalid node ID: missing prefix');

  const prefix = trimmed.slice(0, delimiterIdx);
  const payload = trimmed.slice(delimiterIdx + 1).trim();

  let unpacked: ReadonlyArray<GlobalIdValue>;
  try {
    unpacked = unpackArray(fromBase64Url(payload));
  } catch (cause) {
    throw new NodeIdError(`Invalid node ID payload in '${nodeId}'`, { cause });
  }

  const [templateIndex, ...values] = unpacked;
  if (typeof templateIndex !== 'number') {
    throw new NodeIdError(`Invalid node ID: expected a template index in '${nodeId}'`);
  }

  const metadata = getTypeMetadata(prefix);
  const [scope, ...fieldNames] = metadata?.templates[templateIndex] ?? [];

  const fields: Record<string, GlobalIdValue> = {};
  fieldNames.forEach((name, i) => {
    fields[name] = values[i] ?? null;
  });

  return {
    format: 'next',
    prefix: prefix + DELIMITER,
    typeName: metadata?.type ?? null,
    templateIndex,
    scope: scope ?? null,
    fields,
    values,
    id: values[values.length - 1] ?? null,
  };
};

/** Decodes a legacy (Relay) node ID such as `MDQ6VXNlcjE=`. */
export const decodeLegacyNodeId = (nodeId: string): DecodedLegacyNodeId => {
  const decoded = new TextDecoder().decode(fromBase64Url(nodeId.trim()));
  const separatorIdx = decoded.indexOf(':');
  if (separatorIdx === -1) throw new NodeIdError(`Invalid legacy node ID: '${nodeId}'`);

  const length = Number.parseInt(decoded.slice(0, separatorIdx), 10);
  const rest = decoded.slice(separatorIdx + 1);
  if (!Number.isInteger(length) || length <= 0 || length > rest.length) {
    throw new NodeIdError(`Invalid legacy node ID: '${nodeId}'`);
  }

  return { format: 'legacy', typeName: rest.slice(0, length), id: rest.slice(length) };
};

/** Decodes a node ID of either format. */
export const parseNodeId = (nodeId: string): DecodedNodeId | DecodedLegacyNodeId =>
  isNextNodeId(nodeId) ? decodeNodeId(nodeId) : decodeLegacyNodeId(nodeId);

// --- encoding ---

const buildNodeId = (
  metadata: ResolvedTypeMetadata,
  templateIndex: number,
  values: ReadonlyArray<GlobalIdValue>,
): string => `${metadata.prefix}${DELIMITER}${toBase64Url(packArray([templateIndex, ...values]))}`;

/**
 * Encodes a node ID from positional values, e.g.
 * `encodeNodeId('Issue', repoId, issueId)`.
 *
 * Uses the type's first template; pass `scope` to
 * {@link encodeNodeIdWithFields} to select another one.
 */
export const encodeNodeId = (
  typeName: GlobalIdTypeName | (string & {}),
  ...values: ReadonlyArray<GlobalIdValue>
): string => {
  const metadata = requireMetadata(typeName);
  const fieldNames = metadata.templates[0]?.slice(1);
  if (!fieldNames) throw new NodeIdError(`${metadata.type} has no node ID template`);
  if (values.length !== fieldNames.length) {
    throw new NodeIdError(
      `${metadata.type} node IDs take ${fieldNames.length} value(s) (${fieldNames.join(', ')}), got ${values.length}`,
    );
  }
  return buildNodeId(metadata, 0, values);
};

/**
 * Encodes a node ID from named fields, e.g.
 * `encodeNodeIdWithFields('Discussion', { repo_id: 1, discussion_id: 2 })`.
 *
 * The template is chosen by matching field names; pass `scope` when a type has
 * several templates with the same fields (`ProjectV2` has `opvt` and `upvt`).
 */
export const encodeNodeIdWithFields = (
  typeName: GlobalIdTypeName | (string & {}),
  fields: Readonly<Record<string, GlobalIdValue>>,
  options: { readonly scope?: string } = {},
): string => {
  const metadata = requireMetadata(typeName);
  const given = Object.keys(fields);

  const templateIndex = metadata.templates.findIndex(
    ([scope, ...fieldNames]) =>
      (options.scope === undefined || scope === options.scope) &&
      fieldNames.length === given.length &&
      fieldNames.every((name) => name in fields),
  );
  if (templateIndex === -1) {
    const available = metadata.templates
      .map(([scope, ...fieldNames]) => `${scope}: [${fieldNames.join(', ')}]`)
      .join('; ');
    throw new NodeIdError(
      `No ${metadata.type} node ID template matches fields [${given.join(', ')}]. Available: ${available}`,
    );
  }

  return buildNodeId(
    metadata,
    templateIndex,
    metadata.templates[templateIndex]!.slice(1).map((name) => fields[name] ?? null),
  );
};

/** Encodes a legacy (Relay) node ID. */
export const encodeLegacyNodeId = (typeName: string, id: number | bigint | string): string => {
  const payload = `0${typeName.length}:${typeName}${id}`;
  return typeof Buffer !== 'undefined'
    ? Buffer.from(payload, 'utf8').toString('base64')
    : btoa(payload);
};

/** `U_kgAB` for user 1. */
export const encodeUserNodeId = (databaseId: number | bigint): string => encodeNodeId('User', databaseId);

/** `BOT_kgAB` for bot 1. */
export const encodeBotNodeId = (databaseId: number | bigint): string => encodeNodeId('Bot', databaseId);

/** `O_kgAB` for organization 1. */
export const encodeOrganizationNodeId = (databaseId: number | bigint): string =>
  encodeNodeId('Organization', databaseId);

/** `R_kgDOACN7Mg` for torvalds/linux. */
export const encodeRepoNodeId = (databaseId: number | bigint): string =>
  encodeNodeId('Repository', databaseId);

// --- extraction ---

const toNumber = (value: GlobalIdValue, what: string): number => {
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
  throw new NodeIdError(`${what} is not numeric: ${JSON.stringify(value)}`);
};

/** The object's own database ID, from a node ID of either format. */
export const extractDatabaseId = (nodeId: string): number => {
  const parsed = parseNodeId(nodeId);
  return toNumber(parsed.id, 'Database ID');
};

/** The object's own ID, which is a string for types keyed by name or OID. */
export const extractId = (nodeId: string): GlobalIdValue => parseNodeId(nodeId).id;

/**
 * The database ID of the repository a node belongs to, or `null` when the node
 * is not repository-scoped.
 */
export const extractRepositoryId = (nodeId: string): number | null => {
  const parsed = parseNodeId(nodeId);
  if (parsed.format !== 'next') return null;
  const value = parsed.fields['repo_id'] ?? parsed.fields['repository_id'];
  return value === undefined || value === null ? null : toNumber(value, 'Repository ID');
};
