import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import {
  GLOBAL_ID_METADATA,
  decodeNodeId,
  encodeNodeId,
  encodeNodeIdWithFields,
  encodeOrganizationNodeId,
  encodeRepoNodeId,
  encodeUserNodeId,
  extractDatabaseId,
  extractRepositoryId,
  parseNodeId,
} from '../src/index.js';

try {
  process.loadEnvFile(resolve(import.meta.dirname, '..', '.env'));
} catch {
  // .env file is optional — CI uses env vars directly
}

const TOKEN = process.env['TEST_GITHUB_TOKEN'];

const GraphQLResponseSchema = z.object({
  data: z.record(z.string(), z.unknown()).nullish(),
  errors: z.array(z.object({ message: z.string() })).optional(),
});

const graphql = async (query: string, variables?: Record<string, unknown>, nextIds = true) => {
  const response = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
      ...(nextIds ? { 'X-Github-Next-Global-ID': '1' } : {}),
    },
    body: JSON.stringify({ query, variables }),
  });
  const raw: unknown = await response.json();
  return GraphQLResponseSchema.parse(raw);
};

const rest = async (path: string) => {
  const response = await fetch(`https://api.github.com${path}`, {
    headers: { Authorization: `Bearer ${TOKEN}`, 'X-Github-Next-Global-ID': '1' },
  });
  if (!response.ok) return null;
  return (await response.json()) as Record<string, unknown>;
};

/** Resolves a crafted ID and returns the node's `__typename` plus the queried fields. */
const resolveNode = async (nodeId: string, fragment: string) => {
  const result = await graphql(`query ($id: ID!) { node(id: $id) { __typename ${fragment} } }`, {
    id: nodeId,
  });
  expect(result.errors, `resolving ${nodeId}`).toBeUndefined();
  return z.object({ __typename: z.string() }).loose().parse(result.data?.node);
};

/** Every `{ __typename, id }` pair anywhere in a GraphQL response. */
const collectNodes = (value: unknown, found: Array<{ type: string; id: string }> = []) => {
  if (Array.isArray(value)) {
    for (const item of value) collectNodes(item, found);
  } else if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record['__typename'] === 'string' && typeof record['id'] === 'string') {
      found.push({ type: record['__typename'], id: record['id'] });
    }
    for (const item of Object.values(record)) collectNodes(item, found);
  }
  return found;
};

/** GitHub App tokens (CI's GITHUB_TOKEN) cannot read some public resources. */
const isInaccessible = (errors?: ReadonlyArray<{ message: string }>) =>
  errors?.some((error) => /not accessible by integration/i.test(error.message)) ?? false;

/** Every GraphQL type this run has seen a real ID for. */
const seenTypes = new Set<string>();

/** Decodes an ID, checks it against its GraphQL type, and re-encodes it. */
const expectRoundTrip = (type: string, id: string) => {
  seenTypes.add(type);

  const decoded = decodeNodeId(id);
  expect(decoded.typeName, `type of ${id}`).toBe(type);
  expect(decoded.prefix, `prefix of ${id}`).toBe(`${GLOBAL_ID_METADATA[type as 'User'].prefix}_`);
  expect(Object.keys(decoded.fields).length, `fields of ${id}`).toBe(decoded.values.length);
  expect(decoded.values.at(-1), `id of ${id}`).toBe(decoded.id);

  expect(encodeNodeIdWithFields(type, decoded.fields, { scope: decoded.scope! }), id).toBe(id);
  // Field names identify the template on their own unless two templates share them.
  expect(encodeNodeIdWithFields(type, decoded.fields), id).toBe(id);
  // The positional form always uses the first template.
  if (decoded.templateIndex === 0) {
    expect(encodeNodeId(type, ...decoded.values), id).toBe(id);
  }
};

describe('node IDs against the live GitHub API', { timeout: 120000 }, () => {
  if (!TOKEN) {
    it.skip('TEST_GITHUB_TOKEN not set', () => {});
    return;
  }

  describe('crafting IDs for known objects', () => {
    const knownUsers: ReadonlyArray<[number, string]> = [
      [1, 'mojombo'],
      [2, 'defunkt'],
      [17, 'vanpelt'],
      [100, 'kmarsh'],
      [1024025, 'torvalds'],
      [269053494, 'hubber24-cmyk'],
    ];

    for (const [databaseId, login] of knownUsers) {
      it(`crafts the node ID for user ${login}`, async () => {
        const crafted = encodeUserNodeId(databaseId);
        expect((await rest(`/user/${databaseId}`))?.['node_id']).toBe(crafted);

        const node = await resolveNode(crafted, '... on User { login databaseId }');
        expect(node).toMatchObject({ __typename: 'User', login, databaseId });
      });
    }

    for (const [databaseId, name] of [
      [2325298, 'linux'],
      [10270250, 'react'],
      [41881900, 'vscode'],
      [212613049, 'cli'],
    ] as const) {
      it(`crafts the node ID for repository ${name}`, async () => {
        const crafted = encodeRepoNodeId(databaseId);
        const node = await resolveNode(crafted, '... on Repository { name databaseId id }');
        expect(node).toMatchObject({ __typename: 'Repository', name, databaseId, id: crafted });
      });
    }

    for (const [databaseId, login] of [
      [9919, 'github'],
      [69631, 'facebook'],
      [6154722, 'microsoft'],
    ] as const) {
      it(`crafts the node ID for organization ${login}`, async () => {
        const crafted = encodeOrganizationNodeId(databaseId);
        expect((await rest(`/orgs/${login}`))?.['node_id']).toBe(crafted);
      });
    }
  });

  describe('sweeping real IDs across many types', () => {
    const sweep = (owner: string, name: string) => `
      repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) {
        __typename id
        owner { __typename id }
        licenseInfo { __typename id }
        defaultBranchRef {
          __typename id
          target { __typename id ... on Commit { tree { __typename id } } }
        }
        issues(first: 3) {
          nodes {
            __typename id
            author { __typename ... on Node { id } }
            comments(first: 2) { nodes { __typename id reactions(first: 2) { nodes { __typename id } } } }
            labels(first: 3) { nodes { __typename id } }
            milestone { __typename id }
            timelineItems(first: 8) { nodes { __typename ... on Node { id } } }
          }
        }
        pullRequests(first: 3, states: MERGED) {
          nodes {
            __typename id
            reviews(first: 2) {
              nodes { __typename id comments(first: 2) { nodes { __typename id } } }
            }
            reviewThreads(first: 2) { nodes { __typename id } }
            commits(first: 2) { nodes { __typename id commit { __typename id } } }
            timelineItems(first: 8) { nodes { __typename ... on Node { id } } }
          }
        }
        milestones(first: 2) { nodes { __typename id } }
        releases(first: 2) {
          nodes { __typename id releaseAssets(first: 2) { nodes { __typename id } } tagCommit { __typename id } }
        }
        repositoryTopics(first: 3) { nodes { __typename id topic { __typename id } } }
        languages(first: 3) { nodes { __typename id } }
        refs(first: 3, refPrefix: "refs/tags/") { nodes { __typename id } }
        watchers(first: 3) { nodes { __typename id } }
      }`;

    const repos: ReadonlyArray<[string, string]> = [
      ['facebook', 'react'],
      ['microsoft', 'vscode'],
      ['cli', 'cli'],
      ['rust-lang', 'rust'],
    ];

    it('round-trips every ID returned across several repositories', async () => {
      for (const [owner, name] of repos) {
        const result = await graphql(`{ ${sweep(owner, name)} }`);
        expect(result.errors, `${owner}/${name}`).toBeUndefined();

        const found = collectNodes(result.data);
        expect(found.length, `${owner}/${name}`).toBeGreaterThan(20);
        for (const { type, id } of found) expectRoundTrip(type, id);
      }

      expect(seenTypes.size, [...seenTypes].sort().join(', ')).toBeGreaterThan(30);
    });

    it('round-trips discussion IDs', async () => {
      const result = await graphql(`{
        repository(owner: "vercel", name: "next.js") {
          discussions(first: 3) {
            nodes {
              __typename id
              category { __typename id }
              comments(first: 2) { nodes { __typename id } }
            }
          }
        }
      }`);
      expect(result.errors).toBeUndefined();

      const found = collectNodes(result.data);
      expect(found.length).toBeGreaterThan(0);
      for (const { type, id } of found) expectRoundTrip(type, id);
    });

    it('round-trips gist and sponsor listing IDs', async (ctx) => {
      const result = await graphql(`{
        gists: user(login: "defunkt") {
          gists(first: 3) { nodes { __typename id comments(first: 2) { nodes { __typename id } } } }
        }
        sponsors: user(login: "sindresorhus") { sponsorsListing { __typename id } }
      }`);
      if (isInaccessible(result.errors)) ctx.skip('token cannot read gists or sponsor listings');
      expect(result.errors).toBeUndefined();

      const found = collectNodes(result.data);
      expect(found.length).toBeGreaterThan(0);
      for (const { type, id } of found) expectRoundTrip(type, id);
    });
  });

  describe('crafting IDs from their parts', () => {
    it('crafts a repository-scoped issue ID', async () => {
      const result = await graphql(`{
        repository(owner: "facebook", name: "react") {
          databaseId
          issue(number: 10) { id databaseId }
        }
      }`);
      const repository = z
        .object({ databaseId: z.number(), issue: z.object({ id: z.string(), databaseId: z.number() }) })
        .parse(result.data?.['repository']);

      const crafted = encodeNodeIdWithFields('Issue', {
        repo_id: repository.databaseId,
        issue_id: repository.issue.databaseId,
      });
      expect(crafted).toBe(repository.issue.id);
      expect(extractRepositoryId(crafted)).toBe(repository.databaseId);
      expect(extractDatabaseId(crafted)).toBe(repository.issue.databaseId);

      const node = await resolveNode(crafted, '... on Issue { databaseId }');
      expect(node).toMatchObject({ __typename: 'Issue', databaseId: repository.issue.databaseId });
    });

    it('crafts IDs whose payload is a git OID', async () => {
      const result = await graphql(`{
        repository(owner: "facebook", name: "react") {
          databaseId
          object(expression: "HEAD") {
            ... on Commit { id oid tree { id oid } }
          }
        }
      }`);
      const repository = z
        .object({
          databaseId: z.number(),
          object: z.object({
            id: z.string(),
            oid: z.string(),
            tree: z.object({ id: z.string(), oid: z.string() }),
          }),
        })
        .parse(result.data?.['repository']);

      const commit = encodeNodeIdWithFields('Commit', {
        repo_id: repository.databaseId,
        oid: repository.object.oid,
      });
      const tree = encodeNodeIdWithFields('Tree', {
        repo_id: repository.databaseId,
        oid: repository.object.tree.oid,
      });
      expect(commit).toBe(repository.object.id);
      expect(tree).toBe(repository.object.tree.id);

      const node = await resolveNode(commit, '... on Commit { oid }');
      expect(node).toMatchObject({ __typename: 'Commit', oid: repository.object.oid });
    });

    it('crafts IDs whose payload is a ref name', async () => {
      const result = await graphql(`{
        repository(owner: "facebook", name: "react") {
          databaseId
          defaultBranchRef { id name }
        }
      }`);
      const repository = z
        .object({ databaseId: z.number(), defaultBranchRef: z.object({ id: z.string(), name: z.string() }) })
        .parse(result.data?.['repository']);

      const crafted = encodeNodeIdWithFields('Ref', {
        repository_id: repository.databaseId,
        qualified_name: `refs/heads/${repository.defaultBranchRef.name}`,
      });
      expect(crafted).toBe(repository.defaultBranchRef.id);

      const node = await resolveNode(crafted, '... on Ref { name }');
      expect(node).toMatchObject({ __typename: 'Ref', name: repository.defaultBranchRef.name });
    });

    it('crafts IDs whose whole payload is a name', async () => {
      for (const [type, fields, fragment, expected] of [
        ['License', { license_key: 'mit' }, '... on License { key }', { key: 'mit' }],
        ['License', { license_key: 'apache-2.0' }, '... on License { key }', { key: 'apache-2.0' }],
        ['Topic', { topic_name: 'javascript' }, '... on Topic { name }', { name: 'javascript' }],
        ['Topic', { topic_name: 'machine-learning' }, '... on Topic { name }', { name: 'machine-learning' }],
      ] as const) {
        const crafted = encodeNodeIdWithFields(type, fields);
        expect(await resolveNode(crafted, fragment)).toMatchObject({ __typename: type, ...expected });
      }
    });

    it('crafts a gist ID from its owner and name', async (ctx) => {
      const result = await graphql(`{
        user(login: "defunkt") { databaseId gists(first: 1) { nodes { id name } } }
      }`);
      if (isInaccessible(result.errors)) ctx.skip('token cannot read gists');
      const user = z
        .object({
          databaseId: z.number(),
          gists: z.object({ nodes: z.array(z.object({ id: z.string(), name: z.string() })) }),
        })
        .parse(result.data?.['user']);
      const gist = user.gists.nodes[0];
      expect(gist).toBeDefined();

      expect(encodeNodeIdWithFields('Gist', { user_id: user.databaseId, repo_name: gist!.name })).toBe(
        gist!.id,
      );
    });
  });

  describe('cross-checking the REST API', () => {
    const restChecks: ReadonlyArray<[string, string]> = [
      ['/repos/facebook/react', 'Repository'],
      ['/repos/facebook/react/issues/10', 'Issue'],
      ['/repos/facebook/react/pulls/1', 'PullRequest'],
      ['/repos/facebook/react/labels/Type:%20Bug', 'Label'],
      ['/repos/facebook/react/milestones/1', 'Milestone'],
      ['/repos/facebook/react/releases/latest', 'Release'],
      ['/users/defunkt', 'User'],
      ['/orgs/github', 'Organization'],
      ['/licenses/mit', 'License'],
    ];

    for (const [path, type] of restChecks) {
      it(`decodes the node_id REST returns for ${path}`, async () => {
        const body = await rest(path);
        const nodeId = z.string().parse(body?.['node_id']);
        expectRoundTrip(type, nodeId);

        if (typeof body?.['id'] === 'number') {
          expect(extractDatabaseId(nodeId)).toBe(body['id']);
        }
      });
    }
  });

  describe('legacy IDs', () => {
    it('parses the IDs returned without the next-ID header', async () => {
      const result = await graphql(
        '{ repository(owner: "facebook", name: "react") { id databaseId } user(login: "defunkt") { id databaseId } }',
        undefined,
        false,
      );
      const schema = z.object({ id: z.string(), databaseId: z.number() });
      for (const key of ['repository', 'user'] as const) {
        const object = schema.parse(result.data?.[key]);
        expect(extractDatabaseId(object.id)).toBe(object.databaseId);
        expect(parseNodeId(object.id).typeName).toBe(key === 'repository' ? 'Repository' : 'User');
      }
    });

    it('resolves both formats to the same object', async () => {
      const legacy = 'MDEwOlJlcG9zaXRvcnkxMDI3MDI1MA==';
      const next = encodeRepoNodeId(10270250);
      expect(extractDatabaseId(legacy)).toBe(extractDatabaseId(next));

      for (const id of [legacy, next]) {
        expect(await resolveNode(id, '... on Repository { databaseId }')).toMatchObject({
          __typename: 'Repository',
          databaseId: 10270250,
        });
      }
    });
  });

  it('round-trips the authenticated viewer, which may be a User or a Bot', async () => {
    const result = await graphql('{ viewer { id databaseId } }');
    const viewer = z.object({ id: z.string(), databaseId: z.number() }).parse(result.data?.['viewer']);

    // An app token's viewer reports `__typename: User` but is issued a `BOT_` ID,
    // so trust the prefix rather than the GraphQL type.
    const decoded = decodeNodeId(viewer.id);
    expect(decoded.typeName).toBeOneOf(['User', 'Bot']);
    expect(extractDatabaseId(viewer.id)).toBe(viewer.databaseId);
    expect(encodeNodeId(decoded.typeName!, viewer.databaseId)).toBe(viewer.id);
  });
});
