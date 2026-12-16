import test from 'node:test';
import assert from 'node:assert/strict';

import { fetchCommitAuthors, scanCommitHistory } from '../../src/services/githubImporterCommitAuthors.js';
import { cleanString, normalizeAuthor, normalizeAuthors } from '../../src/services/githubImporterUtils.js';

function commit(name, login = '') {
  return { commit: { author: { name } }, author: login ? { login, type: 'User' } : null };
}

test('authenticated scans continue to page two for human author names', async () => {
  const urls = [];
  const warnings = [];
  const result = await fetchCommitAuthors({
    owner: 'test-owner', repo: 'test-repo', defaultBranch: 'feature/new', authToken: 'token',
    initialCommits: Array.from({ length: 100 }, () => commit('known-login')),
    knownGithubLogins: ['known-login'], warnings,
    cleanString, normalizeAuthor, normalizeAuthors,
    addWarning: (items, source, code) => items.push({ source, code }),
    fetchOptionalJson: async (url) => {
      urls.push(url);
      return [commit('Ada Lovelace'), commit('bot-123'), commit('name-handle'), commit('Alice Example', 'Alice Example')];
    },
  });
  assert.equal(urls.length, 1);
  assert.equal(urls[0].endsWith('commits?per_page=100&sha=feature%2Fnew&page=2'), true);
  assert.deepEqual(result.map((author) => `${author.givenNames} ${author.familyNames}`), ['Ada Lovelace']);
  assert.equal(warnings.length, 0);
});

test('unauthenticated scans stop after the first 100 commits', async () => {
  const warnings = [];
  const result = await fetchCommitAuthors({
    owner: 'test-owner', repo: 'test-repo', initialCommits: Array.from({ length: 100 }, () => commit('Dana Example')),
    warnings, cleanString, normalizeAuthor, normalizeAuthors,
    addWarning: (items, source, code) => items.push({ source, code }),
    fetchOptionalJson: async () => { throw new Error('Should not request another page'); },
  });
  assert.equal(result.length, 1);
  assert.equal(warnings.some((warning) => warning.code === 'commit-author-scan-limited'), true);
});

test('commit history excludes automated identities but accepts hyphenated full names', async () => {
  const result = await fetchCommitAuthors({
    owner: 'test-owner',
    repo: 'test-repo',
    initialCommits: [
      commit('Mary-Jane Watson'),
      commit('Claude Code'),
      commit('Claude Fable'),
      commit('GitHub Actions'),
      commit('GitHub Actions Bot'),
      commit('Jane Doe', 'bot-builder'),
      commit('Dana Example'),
      commit('name_handle'),
      commit('dev@example.com'),
    ],
    warnings: [],
    cleanString,
    normalizeAuthor,
    normalizeAuthors,
    addWarning: () => {},
    fetchOptionalJson: async () => [],
  });

  assert.deepEqual(result.map((author) => `${author.givenNames} ${author.familyNames}`), [
    'Mary Jane Watson',
    'Dana Example',
  ]);
});

test('date bounds exclude out-of-range commits, contributor activity, and co-author trailers', async () => {
  const result = await scanCommitHistory({
    owner: 'test-owner',
    repo: 'test-repo',
    since: '2025-01-01T00:00:00Z',
    until: '2025-12-31T23:59:59.999Z',
    warnings: [],
    cleanString,
    addWarning: () => {},
    fetchOptionalJson: async () => [
      {
        commit: {
          author: { name: 'Before Author', date: '2025-01-01T12:00:00Z' },
          committer: { date: '2024-12-31T23:59:59Z' },
          message: 'Before\n\nCo-authored-by: Before Partner <before@example.com>',
        },
        author: { login: 'before', type: 'User' },
      },
      {
        commit: {
          author: { name: 'Inside Author', date: '2026-01-01T00:00:00Z' },
          committer: { date: '2025-12-31T23:59:59Z' },
          message: 'Inside\n\nCo-authored-by: Inside Partner <inside@example.com>',
        },
        author: { login: 'inside', type: 'User' },
      },
      {
        commit: {
          author: { name: 'Boundary Author', date: '2025-12-31T23:59:59.500Z' },
          committer: { date: '2025-12-31T23:59:59.500Z' },
        },
        author: { login: 'boundary', type: 'User' },
      },
      {
        commit: {
          author: { name: 'After Author', date: '2025-12-31T12:00:00Z' },
          committer: { date: '2026-01-01T00:00:00Z' },
          message: 'After\n\nCo-authored-by: After Partner <after@example.com>',
        },
        author: { login: 'after', type: 'User' },
      },
    ],
  });

  assert.deepEqual(result.names.map(({ name }) => name), ['Inside Author', 'Boundary Author']);
  assert.deepEqual([...result.loginCounts], [['inside', 1], ['boundary', 1]]);
  assert.deepEqual(result.coAuthorNames, ['Inside Partner']);
});

test('known GitHub handles in trailers are not treated as author names', async () => {
  const result = await scanCommitHistory({
    owner: 'o', repo: 'r', knownGithubLogins: ['gwtaylor'],
    initialCommits: [{
      commit: { author: { name: 'Graham Taylor' }, message: 'Work\n\nCo-authored-by: gwtaylor <g@example.com>' },
      author: { login: 'gwtaylor', type: 'User' },
    }],
    warnings: [], cleanString, addWarning: () => {}, fetchOptionalJson: async () => [],
  });
  assert.deepEqual(result.coAuthorNames, []);
  assert.deepEqual(result.names.map(({ name }) => name), ['Graham Taylor']);
});