import assert from 'node:assert/strict';
import test from 'node:test';
import { importCachedGithubMetadata } from '../../src/services/githubImportCache.js';

const repo = 'https://github.com/example/project';
const ok = (title) => ({ metadata: { title }, warnings: [], errors: [] });
const limited = () => ({
  metadata: {},
  warnings: [],
  errors: [{ code: 'rate-limited', message: 'GitHub API rate limit exceeded.' }],
});

function useStorage() {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const entries = new Map();
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: (key) => entries.get(key) ?? null,
      setItem: (key, value) => entries.set(key, value),
      removeItem: (key) => entries.delete(key),
    },
  });
  return {
    entries,
    restore() {
      if (original) Object.defineProperty(globalThis, 'sessionStorage', original);
      else delete globalThis.sessionStorage;
    },
  };
}

test('reuses recent imports and allows an explicit refresh', async () => {
  const storage = useStorage();
  let calls = 0;
  const importer = async () => ok(`Import ${++calls}`);
  try {
    assert.equal((await importCachedGithubMetadata(repo, {}, { importer, now: 1_000 })).metadata.title, 'Import 1');
    const cached = await importCachedGithubMetadata(repo, {}, { importer, now: 2_000 });
    assert.equal(cached.metadata.title, 'Import 1');
    assert.equal(cached.warnings.some((item) => item.code === 'github-cache-used'), true);
    assert.equal(calls, 1);
    const refreshed = await importCachedGithubMetadata(repo, {}, { importer, now: 3_000, forceRefresh: true });
    assert.equal(refreshed.metadata.title, 'Import 2');
    assert.equal(calls, 2);
  } finally {
    storage.restore();
  }
});

test('offers an older cached import only for rate limits and respects the choice and age limit', async () => {
  const storage = useStorage();
  try {
    await importCachedGithubMetadata(repo, {}, { importer: async () => ok('Previous'), now: 1_000 });
    let offers = 0;
    const confirmStale = () => { offers += 1; return true; };
    const accepted = await importCachedGithubMetadata(repo, {}, {
      importer: async () => limited(), now: 11 * 60_000, confirmStale,
    });
    assert.equal(accepted.metadata.title, 'Previous');
    assert.equal(accepted.warnings.some((item) => item.code === 'github-cache-rate-limited'), true);
    assert.equal(offers, 1);

    const declined = await importCachedGithubMetadata(repo, {}, {
      importer: async () => limited(), now: 12 * 60_000, confirmStale: () => false,
    });
    assert.equal(declined.errors[0].code, 'rate-limited');

    const otherFailure = await importCachedGithubMetadata(repo, {}, {
      importer: async () => ({ metadata: {}, warnings: [], errors: [{ code: 'request-failed' }] }),
      now: 12 * 60_000,
      confirmStale,
    });
    assert.equal(otherFailure.errors[0].code, 'request-failed');
    assert.equal(offers, 1);

    const expired = await importCachedGithubMetadata(repo, {}, {
      importer: async () => limited(), now: 61 * 60_000, confirmStale,
    });
    assert.equal(expired.errors[0].code, 'rate-limited');
    assert.equal(offers, 1);
  } finally {
    storage.restore();
  }
});

test('isolates cached imports by repository, token and options without storing the token', async () => {
  const storage = useStorage();
  let calls = 0;
  const importer = async () => ok(`Import ${++calls}`);
  try {
    await importCachedGithubMetadata(repo, { authToken: 'example-token-one' }, { importer, now: 1_000 });
    await importCachedGithubMetadata(repo, { authToken: 'example-token-two' }, { importer, now: 1_000 });
    await importCachedGithubMetadata('https://github.com/example/other', { authToken: 'example-token-one' }, { importer, now: 1_000 });
    await importCachedGithubMetadata(repo, { authToken: 'example-token-one', contributorFallbackLimit: 2 }, { importer, now: 1_000 });
    assert.equal(calls, 4);
    assert.equal((await importCachedGithubMetadata(repo, { authToken: 'example-token-one' }, { importer, now: 2_000 })).metadata.title, 'Import 1');
    assert.equal(JSON.stringify([...storage.entries]).includes('example-token'), false);
  } finally {
    storage.restore();
  }
});

test('does not cache incomplete imports and reports unavailable storage', async () => {
  const storage = useStorage();
  try {
    const partial = { metadata: { title: 'Partial' }, errors: [], warnings: [{ code: 'rate-limited' }] };
    await importCachedGithubMetadata(repo, {}, { importer: async () => partial, now: 1_000 });
    assert.equal(storage.entries.size, 0);
    await importCachedGithubMetadata(repo, {}, {
      importer: async () => ({ ...partial, warnings: [{ code: 'citation-file-invalid' }] }),
      now: 1_000,
    });
    assert.equal(storage.entries.size, 0);

    await importCachedGithubMetadata(repo, {}, {
      importer: async () => ({ ...partial, warnings: [{ code: 'contributor-names-unavailable' }] }),
      now: 1_000,
    });
    assert.equal(storage.entries.size, 1);
    storage.entries.clear();

    globalThis.sessionStorage.setItem = () => { throw new Error('Storage full'); };
    const result = await importCachedGithubMetadata(repo, {}, { importer: async () => ok('Complete'), now: 2_000 });
    assert.equal(result.metadata.title, 'Complete');
    assert.equal(result.warnings.some((item) => item.code === 'github-cache-unavailable'), true);
  } finally {
    storage.restore();
  }
});

test('removes a corrupt cache entry before saving a fresh import', async () => {
  const storage = useStorage();
  try {
    await importCachedGithubMetadata(repo, {}, { importer: async () => ok('Previous'), now: 1_000 });
    const [key] = storage.entries.keys();
    storage.entries.set(key, '{invalid JSON');

    const result = await importCachedGithubMetadata(repo, {}, {
      importer: async () => ok('Fresh'),
      now: 2_000,
    });

    assert.equal(result.metadata.title, 'Fresh');
    assert.equal(result.warnings.some((item) => item.code === 'github-cache-unavailable'), false);
    assert.equal(JSON.parse(storage.entries.get(key)).result.metadata.title, 'Fresh');
  } finally {
    storage.restore();
  }
});

test('does not add cache warnings for invalid repository URLs', async () => {
  const storage = useStorage();
  try {
    const result = await importCachedGithubMetadata('not-a-github-url', {}, {
      importer: async () => ({
        metadata: {},
        warnings: [],
        errors: [{ code: 'invalid-repository-url', message: 'Invalid GitHub repository URL.' }],
      }),
    });

    assert.equal(result.errors[0].code, 'invalid-repository-url');
    assert.equal(result.warnings.some((item) => item.code === 'github-cache-unavailable'), false);
  } finally {
    storage.restore();
  }
});

test('skips token-scoped caching without secure token fingerprinting', async () => {
  const storage = useStorage();
  const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  try {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {} });

    const result = await importCachedGithubMetadata(repo, { authToken: 'example-token' }, {
      importer: async () => ok('Fresh'),
      now: 1_000,
    });

    assert.equal(result.metadata.title, 'Fresh');
    assert.equal(result.warnings.some((item) => item.code === 'github-cache-unavailable'), false);
    assert.equal(storage.entries.size, 0);
  } finally {
    if (originalCrypto) Object.defineProperty(globalThis, 'crypto', originalCrypto);
    else delete globalThis.crypto;
    storage.restore();
  }
});
