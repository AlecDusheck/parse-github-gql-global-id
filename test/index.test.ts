import { describe, it, expect } from 'vitest';
import {
  GLOBAL_ID_METADATA,
  TYPE_NAME_BY_PREFIX,
  NodeIdError,
  decodeLegacyNodeId,
  decodeNodeId,
  encodeBotNodeId,
  encodeLegacyNodeId,
  encodeNodeId,
  encodeNodeIdWithFields,
  encodeOrganizationNodeId,
  encodeRepoNodeId,
  encodeUserNodeId,
  extractDatabaseId,
  extractId,
  extractRepositoryId,
  getTypeMetadata,
  isLegacyNodeId,
  isNextNodeId,
  parseNodeId,
  type GlobalIdValue,
} from '../src/index.js';

/** Node IDs captured from the live GraphQL API with `X-Github-Next-Global-ID: 1`. */
const LIVE_IDS: ReadonlyArray<{
  nodeId: string;
  type: string;
  scope: string;
  fields: Record<string, GlobalIdValue>;
}> = [
  { nodeId: 'U_kgAB', type: 'User', scope: 'u', fields: { id: 1 } },
  { nodeId: 'U_kgDNEuA', type: 'User', scope: 'u', fields: { id: 4832 } },
  { nodeId: 'U_kgDOAA-gGQ', type: 'User', scope: 'u', fields: { id: 1024025 } },
  { nodeId: 'U_kgDOEAluNg', type: 'User', scope: 'u', fields: { id: 269053494 } },
  { nodeId: 'R_kgDOACN7Mg', type: 'Repository', scope: 'r', fields: { id: 2325298 } },
  { nodeId: 'R_kgDOAJy2Kg', type: 'Repository', scope: 'r', fields: { id: 10270250 } },
  {
    nodeId: 'I_kwDOAJy2Ks4A47jA',
    type: 'Issue',
    scope: 'ri',
    fields: { repo_id: 10270250, issue_id: 14923968 },
  },
  {
    nodeId: 'IC_kwDOAJy2Ks4BHLsh',
    type: 'IssueComment',
    scope: 'ric',
    fields: { repo_id: 10270250, issue_comment_id: 18660129 },
  },
  {
    nodeId: 'PR_kwDOAJy2Ks4AW5T8',
    type: 'PullRequest',
    scope: 'rpr',
    fields: { repo_id: 10270250, pull_request_id: 6001916 },
  },
  {
    nodeId: 'PRRT_kwDOAJy2Ks4Ah2fP',
    type: 'PullRequestReviewThread',
    scope: 'rprrt',
    fields: { repo_id: 10270250, pull_request_review_thread_id: 8873935 },
  },
  {
    nodeId: 'MI_kwDOAJy2Ks4ABWrs',
    type: 'Milestone',
    scope: 'rm',
    fields: { repo_id: 10270250, milestone_id: 355052 },
  },
  {
    nodeId: 'RE_kwDOAJy2Ks4VQh9H',
    type: 'Release',
    scope: 'rr',
    fields: { repo_id: 10270250, release_id: 356654919 },
  },
  // A label ID whose database ID needs a msgpack uint64.
  {
    nodeId: 'LA_kwDOACN7Ms8AAAABbwNe0g',
    type: 'Label',
    scope: 'rl',
    fields: { repo_id: 2325298, label_id: 6157459154 },
  },
  // Three-part, issue-scoped timeline events.
  {
    nodeId: 'MEE_lADOAJy2Ks4A44MpzgME5JQ',
    type: 'MentionedEvent',
    scope: 'rm',
    fields: { repo_id: 10270250, issue_id: 14910249, id: 50652308 },
  },
  {
    nodeId: 'SE_lADOAJy2Ks4A44MpzgME5JU',
    type: 'SubscribedEvent',
    scope: 'rse',
    fields: { repo_id: 10270250, issue_id: 14910249, subscribed_event_id: 50652309 },
  },
  // String payloads: names, keys, and git OIDs.
  { nodeId: 'L_kgCjbWl0', type: 'License', scope: 'l', fields: { license_key: 'mit' } },
  { nodeId: 'L_kgClb3RoZXI', type: 'License', scope: 'l', fields: { license_key: 'other' } },
  { nodeId: 'TO_kgCqamF2YXNjcmlwdA', type: 'Topic', scope: 't', fields: { topic_name: 'javascript' } },
  {
    nodeId: 'REF_kwDOACN7MrFyZWZzL2hlYWRzL21hc3Rlcg',
    type: 'Ref',
    scope: 'rr',
    fields: { repository_id: 2325298, qualified_name: 'refs/heads/master' },
  },
  {
    nodeId: 'REF_kwDOAJy2KrFyZWZzL3RhZ3MvMC4xNC4xMA',
    type: 'Ref',
    scope: 'rr',
    fields: { repository_id: 10270250, qualified_name: 'refs/tags/0.14.10' },
  },
  {
    nodeId: 'C_kwDOACN7MtoAKDUwMmQ0NTc3NGFmMDlmMWM2ODFjNzU0YzRiN2NkZmI1ZDdmNzJmZDk',
    type: 'Commit',
    scope: 'rc',
    fields: { repo_id: 2325298, oid: '502d45774af09f1c681c754c4b7cdfb5d7f72fd9' },
  },
  {
    nodeId: 'TREE_kwDOAJy2KtoAKGRhOWRiMmQyYThkMjI5NjlhMGFmODRmOTNkYjBkYjUwZmI3YzEyMWY',
    type: 'Tree',
    scope: 'rt',
    fields: { repo_id: 10270250, oid: 'da9db2d2a8d22969a0af84f93db0db50fb7c121f' },
  },
];

describe('registry', () => {
  it('covers every type GitHub registers a node ID prefix for', () => {
    expect(Object.keys(GLOBAL_ID_METADATA).length).toBe(354);
  });

  it('maps each prefix to exactly one type', () => {
    expect(Object.keys(TYPE_NAME_BY_PREFIX).length).toBe(Object.keys(GLOBAL_ID_METADATA).length);
  });

  it('gives every type at least one template', () => {
    for (const [type, metadata] of Object.entries(GLOBAL_ID_METADATA)) {
      expect(metadata.prefix, type).toMatch(/^[A-Z]+$/);
      expect(metadata.templates.length, type).toBeGreaterThan(0);
      for (const [scope, ...fields] of metadata.templates) {
        expect(scope, type).toMatch(/^[a-z_0-9]+$/);
        expect(fields.length, type).toBeGreaterThan(0);
      }
    }
  });

  it('keeps template scopes unique within a type', () => {
    for (const [type, metadata] of Object.entries(GLOBAL_ID_METADATA)) {
      const scopes = metadata.templates.map(([scope]) => scope);
      expect(new Set(scopes).size, type).toBe(scopes.length);
    }
  });

  it('looks up metadata by type name and by prefix', () => {
    expect(getTypeMetadata('PullRequestReviewComment')).toEqual(getTypeMetadata('PRRC'));
    expect(getTypeMetadata('PullRequestReviewComment')?.prefix).toBe('PRRC');
    expect(getTypeMetadata('NotAThing')).toBeNull();
  });
});

describe('decodeNodeId', () => {
  for (const { nodeId, type, scope, fields } of LIVE_IDS) {
    it(`decodes ${type} ${nodeId}`, () => {
      const decoded = decodeNodeId(nodeId);
      expect(decoded.format).toBe('next');
      expect(decoded.typeName).toBe(type);
      expect(decoded.scope).toBe(scope);
      expect(decoded.fields).toEqual(fields);
      expect(decoded.values).toEqual(Object.values(fields));
      expect(decoded.id).toBe(Object.values(fields).at(-1));
      expect(decoded.prefix).toBe(`${GLOBAL_ID_METADATA[type as 'User'].prefix}_`);
    });
  }

  it('reports the template index for multi-template types', () => {
    expect(decodeNodeId(encodeNodeIdWithFields('App', { org_id: 1, app_id: 2 })).templateIndex).toBe(1);
    expect(decodeNodeId(encodeNodeIdWithFields('App', { org_id: 1, app_id: 2 })).scope).toBe('oa');
  });

  it('decodes IDs from unregistered prefixes without field names', () => {
    const decoded = decodeNodeId('ZZZZ_kgAB');
    expect(decoded.typeName).toBeNull();
    expect(decoded.scope).toBeNull();
    expect(decoded.fields).toEqual({});
    expect(decoded.values).toEqual([1]);
  });

  it('tolerates surrounding quotes and whitespace', () => {
    expect(decodeNodeId('  "U_kgAB"  ').id).toBe(1);
  });

  it('rejects IDs without a prefix', () => {
    expect(() => decodeNodeId('kgAB')).toThrow(NodeIdError);
    expect(() => decodeNodeId('kgAB')).toThrow('missing prefix');
  });

  it('rejects payloads that are not msgpack arrays', () => {
    expect(() => decodeNodeId('U_AAAA')).toThrow(NodeIdError);
  });

  it('rejects payloads with a non-numeric template index', () => {
    expect(() => decodeNodeId('U_kqNtaXQB')).toThrow('template index');
  });
});

describe('encodeNodeId', () => {
  for (const { nodeId, type, fields } of LIVE_IDS) {
    it(`re-encodes ${type} ${nodeId}`, () => {
      expect(encodeNodeId(type, ...Object.values(fields))).toBe(nodeId);
    });
  }

  it('accepts a prefix in place of a type name', () => {
    expect(encodeNodeId('U', 1)).toBe('U_kgAB');
  });

  it('rejects unknown types', () => {
    expect(() => encodeNodeId('Nonsense', 1)).toThrow('Unknown node ID type');
  });

  it('rejects the wrong number of values', () => {
    expect(() => encodeNodeId('Issue', 1)).toThrow('take 2 value(s) (repo_id, issue_id)');
    expect(() => encodeNodeId('User', 1, 2)).toThrow('take 1 value(s) (id)');
  });
});

describe('encodeNodeIdWithFields', () => {
  for (const { nodeId, type, fields } of LIVE_IDS) {
    it(`re-encodes ${type} ${nodeId} from named fields`, () => {
      expect(encodeNodeIdWithFields(type, fields)).toBe(nodeId);
    });
  }

  it('is insensitive to field order', () => {
    expect(encodeNodeIdWithFields('Issue', { issue_id: 14923968, repo_id: 10270250 })).toBe(
      'I_kwDOAJy2Ks4A47jA',
    );
  });

  it('selects the template matching the given field names', () => {
    expect(decodeNodeId(encodeNodeIdWithFields('App', { user_id: 1, app_id: 2 })).scope).toBe('ua');
    expect(decodeNodeId(encodeNodeIdWithFields('App', { enterprise_id: 1, app_id: 2 })).scope).toBe('ea');
    expect(decodeNodeId(encodeNodeIdWithFields('Project', { repo_id: 1, project_id: 2 })).scope).toBe('rp');
  });

  it('disambiguates same-shaped templates by scope', () => {
    const org = encodeNodeIdWithFields('ProjectV2', { owner_id: 1, id: 2 }, { scope: 'opvt' });
    const user = encodeNodeIdWithFields('ProjectV2', { owner_id: 1, id: 2 }, { scope: 'upvt' });
    expect(org).not.toBe(user);
    expect(decodeNodeId(org).templateIndex).toBe(0);
    expect(decodeNodeId(user).templateIndex).toBe(1);
  });

  it('rejects fields that match no template', () => {
    expect(() => encodeNodeIdWithFields('Issue', { repo_id: 1 })).toThrow(
      'No Issue node ID template matches fields [repo_id]',
    );
    expect(() => encodeNodeIdWithFields('App', { user_id: 1, app_id: 2 }, { scope: 'oa' })).toThrow(NodeIdError);
  });
});

describe('every registered type round-trips', () => {
  it('encodes and decodes a synthetic ID for all 354 types', () => {
    for (const [type, metadata] of Object.entries(GLOBAL_ID_METADATA)) {
      metadata.templates.forEach(([scope, ...fieldNames], templateIndex) => {
        const fields = Object.fromEntries(fieldNames.map((name, i) => [name, (i + 1) * 1000]));
        const nodeId = encodeNodeIdWithFields(type, fields, { scope });
        const decoded = decodeNodeId(nodeId);

        expect(decoded.typeName, type).toBe(type);
        expect(decoded.templateIndex, type).toBe(templateIndex);
        expect(decoded.scope, type).toBe(scope);
        expect(decoded.fields, type).toEqual(fields);
        expect(nodeId.startsWith(`${metadata.prefix}_`), type).toBe(true);
      });
    }
  });
});

describe('msgpack integer widths', () => {
  const boundaries = [
    0, 1, 127, 128, 255, 256, 65535, 65536, 4294967295, 4294967296, 6157459154, Number.MAX_SAFE_INTEGER,
  ];

  for (const databaseId of boundaries) {
    it(`round-trips database ID ${databaseId}`, () => {
      expect(extractDatabaseId(encodeUserNodeId(databaseId))).toBe(databaseId);
      expect(extractDatabaseId(encodeRepoNodeId(databaseId))).toBe(databaseId);
    });
  }

  it('accepts bigint input', () => {
    expect(encodeUserNodeId(269053494n)).toBe('U_kgDOEAluNg');
  });

  it('returns a bigint past the safe-integer range', () => {
    const nodeId = encodeUserNodeId(18446744073709551615n);
    expect(extractId(nodeId)).toBe(18446744073709551615n);
  });

  it('rejects non-integer values', () => {
    expect(() => encodeUserNodeId(1.5)).toThrow('must be integers');
  });
});

describe('msgpack string widths', () => {
  const strings = ['', 'a', 'x'.repeat(31), 'x'.repeat(32), 'x'.repeat(255), 'x'.repeat(256), 'ünïcøde ✓'];

  for (const value of strings) {
    it(`round-trips a ${value.length}-character topic name`, () => {
      expect(extractId(encodeNodeId('Topic', value))).toBe(value);
    });
  }
});

describe('legacy node IDs', () => {
  const fixtures: ReadonlyArray<[string, string, string]> = [
    ['MDQ6VXNlcjE=', 'User', '1'],
    ['MDEwOlJlcG9zaXRvcnkyMzI1Mjk4', 'Repository', '2325298'],
    ['MDU6SXNzdWUx', 'Issue', '1'],
  ];

  for (const [nodeId, type, id] of fixtures) {
    it(`decodes ${nodeId}`, () => {
      expect(decodeLegacyNodeId(nodeId)).toEqual({ format: 'legacy', typeName: type, id });
    });

    it(`encodes ${type} ${id}`, () => {
      expect(encodeLegacyNodeId(type, id)).toBe(nodeId);
    });
  }

  it('rejects malformed legacy IDs', () => {
    expect(() => decodeLegacyNodeId('bm90aGluZw==')).toThrow(NodeIdError);
  });
});

describe('format detection', () => {
  it('distinguishes next IDs from legacy IDs', () => {
    expect(isNextNodeId('U_kgAB')).toBe(true);
    expect(isLegacyNodeId('U_kgAB')).toBe(false);
    expect(isNextNodeId('MDQ6VXNlcjE=')).toBe(false);
    expect(isLegacyNodeId('MDQ6VXNlcjE=')).toBe(true);
  });

  it('parses either format', () => {
    expect(parseNodeId('U_kgAB')).toMatchObject({ format: 'next', typeName: 'User', id: 1 });
    expect(parseNodeId('MDQ6VXNlcjE=')).toMatchObject({ format: 'legacy', typeName: 'User', id: '1' });
  });
});

describe('extraction helpers', () => {
  it('extracts the object database ID from both formats', () => {
    expect(extractDatabaseId('I_kwDOAJy2Ks4A47jA')).toBe(14923968);
    expect(extractDatabaseId('MDQ6VXNlcjE=')).toBe(1);
  });

  it('throws when the object ID is not numeric', () => {
    expect(() => extractDatabaseId('TO_kgCqamF2YXNjcmlwdA')).toThrow('not numeric');
    expect(extractId('TO_kgCqamF2YXNjcmlwdA')).toBe('javascript');
  });

  it('extracts the owning repository ID', () => {
    expect(extractRepositoryId('I_kwDOAJy2Ks4A47jA')).toBe(10270250);
    expect(extractRepositoryId('REF_kwDOACN7MrFyZWZzL2hlYWRzL21hc3Rlcg')).toBe(2325298);
    expect(extractRepositoryId('U_kgAB')).toBeNull();
    expect(extractRepositoryId('MDQ6VXNlcjE=')).toBeNull();
  });
});

describe('top-level helpers', () => {
  it('encodes the top-level owner types', () => {
    expect(encodeUserNodeId(1)).toBe('U_kgAB');
    expect(encodeBotNodeId(1)).toBe('BOT_kgAB');
    expect(encodeOrganizationNodeId(1)).toBe('O_kgAB');
    expect(encodeRepoNodeId(2325298)).toBe('R_kgDOACN7Mg');
  });
});

describe('base64url output', () => {
  it('never emits +, / or padding', () => {
    for (let databaseId = 0; databaseId < 5000; databaseId += 7) {
      const nodeId = encodeUserNodeId(databaseId);
      expect(nodeId).not.toMatch(/[+/=]/);
      expect(extractDatabaseId(nodeId)).toBe(databaseId);
    }
  });

  it('uses the URL-safe alphabet where standard base64 would not', () => {
    expect(encodeUserNodeId(1000)).toBe('U_kgDNA-g');
  });
});
