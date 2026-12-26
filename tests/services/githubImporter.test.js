import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildGithubCommitListApiUrl,
  buildGithubRequestConfig,
  fetchJson,
} from '../../src/services/githubApi.js';
import {
  addCitationConsistencyWarnings,
  importGithubMetadata,
  mergeMetadata,
  parseCitationCff,
  parseZenodoJson,
  resolvePreferredCitationPath,
  summarizeImportedMetadataFiles,
  validateImportedMetadataFiles,
} from '../../src/services/githubImporter.js';
import { stripWrappingQuotes } from '../../src/services/githubImporterUtils.js';
import { normalizeMetadata } from '../../src/metadata/normalizeMetadata.js';
import { toZenodoJson } from '../../src/services/zenodo.js';

test('description falls back to GitHub About before README, preserving metadata precedence', () => {
  const sources = {
    citation: { abstract: 'Citation description' },
    zenodo: { abstract: 'Zenodo description' },
    packageMeta: { abstract: 'Package description' },
    repo: { description: 'GitHub About description' },
    readme: 'README description',
  };
  assert.equal(mergeMetadata(sources).abstract, 'Citation description');
  assert.equal(mergeMetadata({ ...sources, citation: null }).abstract, 'Zenodo description');
  assert.equal(mergeMetadata({ ...sources, citation: null, zenodo: null }).abstract, 'Package description');
  assert.equal(mergeMetadata({ ...sources, citation: null, zenodo: null, packageMeta: null }).abstract, 'GitHub About description');
  assert.equal(mergeMetadata({ ...sources, citation: null, zenodo: null, packageMeta: null, repo: { description: '  ' } }).abstract, 'README description');
  assert.equal(mergeMetadata({ ...sources, citation: null, zenodo: null, packageMeta: null, repo: { description: null } }).abstract, 'README description');
});

function jsonResponse(data) {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: { get: () => null },
    text: async () => JSON.stringify(data),
  };
}

function createImporterFetch({ initialCommits = [], filteredCommits = [], contributors = [] } = {}) {
  return async (url) => {
    const value = String(url);
    if (value.endsWith('/repos/test-owner/test-repo')) {
      return jsonResponse({
        name: 'test-repo',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        license: { spdx_id: 'MIT' },
        created_at: '2020-01-01T00:00:00Z',
      });
    }
    if (value.endsWith('/releases?per_page=1')) return jsonResponse([]);
    if (value.endsWith('/commits?per_page=1&sha=main')) {
      return jsonResponse([{ commit: { committer: { date: '2025-01-02T00:00:00Z' } } }]);
    }
    if (value.includes('/commits?per_page=100&sha=main')) {
      return jsonResponse(value.includes('&since=') || value.includes('&until=') ? filteredCommits : initialCommits);
    }
    if (value.includes('/contributors?')) return jsonResponse(contributors);
    const profileMatch = value.match(/\/users\/([^/?]+)$/);
    if (profileMatch) {
      return jsonResponse({
        login: profileMatch[1],
        type: 'User',
        name: profileMatch[1] === 'alice' ? 'Alice Example' : 'Other Example',
      });
    }
    throw new Error(`Unexpected fetch URL: ${value}`);
  };
}


test('parseCitationCff extracts top-level fields from common CFF content', () => {
  const parsed = parseCitationCff(`cff-version: 1.2.0
message: "Cite this software"
title: "OpenCite"
version: "1.2.3"
date-released: "2026-07-12"
repository-code: "https://github.com/Imageomics/OpenCite"
license: "MIT"
keywords:
  - imageomics
  - citation
authors:
  - family-names: "Doe"
    given-names: "Jane"
`);

  assert.equal(parsed.title, 'OpenCite');
  assert.equal(parsed.version, '1.2.3');
  assert.equal(parsed.publicationDate, '2026-07-12');
  assert.equal(parsed.repositoryCode, 'https://github.com/Imageomics/OpenCite');
  assert.deepEqual(parsed.keywords, ['imageomics', 'citation']);
  assert.equal(parsed.authors.length, 1);
});

test('buildGithubRequestConfig returns the same GitHub request-field shape', () => {
  const onWarning = () => {};
  const config = buildGithubRequestConfig({
    authToken: 'token-123',
    source: 'release',
    label: 'the latest release',
    onWarning,
  });

  assert.deepEqual(config, {
    authToken: 'token-123',
    source: 'release',
    label: 'the latest release',
    onWarning,
  });
});

test('fetchJson recognizes GitHub rate-limit 403 responses from the response message', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json(
    { message: 'API rate limit exceeded for 127.0.0.1.' },
    { status: 403 },
  );

  try {
    const result = await fetchJson('https://api.github.com/repos/test-owner/test-repo');
    assert.equal(result.rateLimited, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchJson recognizes GitHub HTTP 429 as rate limiting', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ message: 'Too many requests' }, { status: 429 });
  try {
    assert.equal((await fetchJson('https://api.github.com/repos/test-owner/test-repo')).rateLimited, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('buildGithubCommitListApiUrl preserves default branch filters and encodes branch names', () => {
  assert.equal(
    buildGithubCommitListApiUrl('Imageomics', 'OpenCite'),
    'https://api.github.com/repos/Imageomics/OpenCite/commits?per_page=1',
  );

  assert.equal(
    buildGithubCommitListApiUrl('Imageomics', 'OpenCite', 'feature/my-branch'),
    'https://api.github.com/repos/Imageomics/OpenCite/commits?per_page=1&sha=feature%2Fmy-branch',
  );
});

test('stripWrappingQuotes removes matching quote wrappers without altering inner text', () => {
  assert.equal(stripWrappingQuotes('"OpenCite"'), 'OpenCite');
  assert.equal(stripWrappingQuotes("'OpenCite'"), 'OpenCite');
  assert.equal(stripWrappingQuotes('OpenCite'), 'OpenCite');
  assert.equal(stripWrappingQuotes('"quoted \\"text\\""'), 'quoted \\"text\\"');
  assert.equal(stripWrappingQuotes('"OpenCite\''), '"OpenCite\'');
});

test('parseCitationCff emits warning for preferred-citation sections', () => {
  const parsed = parseCitationCff(`cff-version: 1.2.0
title: "OpenCite"
preferred-citation:
  type: article
  title: "Preferred paper"
`);

  assert.ok(Array.isArray(parsed._warnings));
  assert.equal(parsed._warnings.length > 0, true);
  assert.match(parsed._warnings[0], /preferred-citation/i);
});

test('parseCitationCff pulls authors and key metadata fields from citation content', () => {
  const parsed = parseCitationCff(`cff-version: 1.2.0
title: "OpenCite"
abstract: "Citation metadata tool"
version: "2.0.0"
date-released: "2026-07-13"
repository-code: "https://github.com/Imageomics/OpenCite"
license: "MIT"
doi: "10.5281/zenodo.1234567"
keywords:
  - metadata
  - citation
authors:
  - name: "Jane Doe"
    affiliation: "Imageomics Lab"
    orcid: "https://orcid.org/0000-0002-1825-0097"
references:
  - doi: "10.1000/xyz123"
  - url: "https://example.org/paper"
`);

  assert.equal(parsed.title, 'OpenCite');
  assert.equal(parsed.abstract, 'Citation metadata tool');
  assert.equal(parsed.version, '2.0.0');
  assert.equal(parsed.publicationDate, '2026-07-13');
  assert.equal(parsed.repositoryCode, 'https://github.com/Imageomics/OpenCite');
  assert.equal(parsed.license, 'MIT');
  assert.equal(parsed.doi, '10.5281/zenodo.1234567');
  assert.deepEqual(parsed.keywords, ['metadata', 'citation']);

  assert.equal(parsed.authors.length, 1);
  assert.equal(parsed.authors[0].givenNames, 'Jane');
  assert.equal(parsed.authors[0].familyNames, 'Doe');
  assert.equal(parsed.authors[0].affiliation, 'Imageomics Lab');
  assert.equal(parsed.authors[0].orcid, 'https://orcid.org/0000-0002-1825-0097');

  assert.deepEqual(parsed.references, ['https://doi.org/10.1000/xyz123', 'https://example.org/paper']);
});

test('parseCitationCff strips quotes and trailing comments from scalar and reference values', () => {
  const parsed = parseCitationCff(`cff-version: 1.2.0
title: "OpenCite"
doi: "10.5281/zenodo.22310628" # Persist the version-agnostic Zenodo DOI
version: 1.0.0 # release
references:
  - type: article
    title: "Example paper"
    doi: "10.1000/xyz123" # cited DOI
`);

  assert.equal(parsed.doi, '10.5281/zenodo.22310628');
  assert.equal(parsed.version, '1.0.0');
  assert.deepEqual(parsed.references, ['https://doi.org/10.1000/xyz123']);
});

test('parseCitationCff keeps "#" inside quoted inline reference values', () => {
  const parsed = parseCitationCff(`cff-version: 1.2.0
references:
  - title: "Project #1" # inline mapping
    type: software
  - "Plain citation #2" # scalar reference
`);

  assert.deepEqual(parsed.references, ['Project #1', 'Plain citation #2']);
});

test('parseCitationCff unescapes doubled single quotes in single-quoted values', () => {
  const parsed = parseCitationCff(`cff-version: 1.2.0
title: 'It''s OpenCite' # single-quoted
`);

  assert.equal(parsed.title, 'It\'s OpenCite');
});

test('parseCitationCff strips single quotes from author fields', () => {
  const parsed = parseCitationCff(`cff-version: 1.2.0
authors:
  - family-names: 'Zissou'
    given-names: 'Matthew J'
    orcid: 'https://orcid.org/0000-0003-2664-451X'
`);

  assert.equal(parsed.authors.length, 1);
  assert.equal(parsed.authors[0].givenNames, 'Matthew J');
  assert.equal(parsed.authors[0].familyNames, 'Zissou');
  assert.equal(parsed.authors[0].orcid, 'https://orcid.org/0000-0003-2664-451X');
});

test('parseZenodoJson extracts grants and references from zenodo metadata', () => {
  const parsed = parseZenodoJson(JSON.stringify({
    title: 'OpenCite',
    version: '0.1.0',
    publication_date: '2026-07-12',
    grants: [{ id: '021nxhr62::2118240' }],
    references: ['https://doi.org/10.1000/xyz123'],
    creators: [{ name: 'Doe, Jane', affiliation: 'Imageomics' }],
  }));

  assert.deepEqual(parsed.grants, ['021nxhr62::2118240']);
  assert.deepEqual(parsed.references, ['https://doi.org/10.1000/xyz123']);
  assert.equal(parsed.authors.length, 1);
});

test('exports a CFF ORCID to Zenodo without a matching GitHub profile', () => {
  const citation = parseCitationCff(`cff-version: 1.2.0
authors:
  - family-names: Thompson
    given-names: Matthew J
    orcid: https://orcid.org/0000-0003-0583-8585
`);
  const zenodo = parseZenodoJson(JSON.stringify({
    creators: [{ name: 'Thompson, Matthew J.', affiliation: 'The Ohio State University' }],
  }));
  const metadata = mergeMetadata({ citation, zenodo, contributors: [], contributorLookupAuthors: [] });
  const output = JSON.parse(toZenodoJson(normalizeMetadata(metadata)));
  assert.deepEqual(output.creators, [{
    name: 'Thompson, Matthew J',
    orcid: '0000-0003-0583-8585',
    affiliation: 'The Ohio State University',
  }]);
});

test('addCitationConsistencyWarnings reports repository/license mismatches and invalid versions', () => {
  const warnings = [];

  addCitationConsistencyWarnings({
    warnings,
    citation: {
      version: '1.0',
      publicationDate: '2026-07-01',
      repositoryCode: 'https://github.com/Imageomics/OldRepo',
      license: 'Apache-2.0',
    },
    zenodo: {
      version: '0.9',
      publicationDate: '2026-07-02',
      license: 'GPL-3.0',
    },
    releaseData: {
      tag_name: 'v1.1',
      published_at: '2026-07-03T00:00:00Z',
    },
    repoData: {
      html_url: 'https://github.com/Imageomics/OpenCite',
      license: { spdx_id: 'MIT' },
    },
    metadata: {
      version: '1.1.0',
    },
  });

  const codes = new Set(warnings.map((warning) => warning.code));

  assert.equal(codes.has('repository-url-mismatch'), true);
  assert.equal(codes.has('invalid-version'), true);
  assert.equal(codes.has('cross-file-version-mismatch'), true);
  assert.equal(codes.has('date-mismatch'), false);
  assert.equal(codes.has('license-mismatch'), true);
});

test('addCitationConsistencyWarnings treats v-prefixed versions and normalized repository URLs as equivalent', () => {
  const warnings = [];

  addCitationConsistencyWarnings({
    warnings,
    citation: {
      version: '1.2.3',
      repositoryCode: 'git+https://github.com/Imageomics/OpenCite.git',
      publicationDate: '2026-07-12',
      license: 'MIT',
    },
    zenodo: {
      version: '1.2.3',
      publicationDate: '2026-07-12',
      license: 'mit',
    },
    releaseData: {
      tag_name: 'v1.2.3',
      published_at: '2026-07-12T13:00:00Z',
    },
    repoData: {
      html_url: 'https://github.com/imageomics/OpenCite/',
      license: { spdx_id: 'MIT' },
    },
    metadata: {
      version: '1.2.3',
    },
  });

  const mismatchCodes = new Set(
    warnings
      .map((warning) => warning.code)
      .filter((code) =>
        ['version-mismatch', 'cross-file-version-mismatch', 'repository-url-mismatch', 'date-mismatch', 'license-mismatch'].includes(code),
      ),
  );

  assert.deepEqual([...mismatchCodes], []);
});

test('validateImportedMetadataFiles flags invalid CITATION.cff and .zenodo.json content', () => {
  const warnings = validateImportedMetadataFiles({
    'CITATION.cff': `cff-version: 1.2.0
title: "OpenCite"
version: "1.0.0"
date-released: "2026-99-99"
`,
    '.zenodo.json': JSON.stringify({
      title: 'OpenCite',
      version: '',
      publication_date: '2026-13-01',
      upload_type: 'software',
      creators: [],
      grants: [{ id: 'invalid' }],
    }),
  });

  const codes = new Set(warnings.map((warning) => warning.code));
  assert.equal(codes.has('citation-file-invalid'), true);
  assert.equal(codes.has('zenodo-file-invalid'), true);
});

test('validateImportedMetadataFiles accepts complete catalog metadata without upload_type', () => {
  const warnings = validateImportedMetadataFiles({
    'CITATION.cff': `cff-version: 1.2.0
title: "Imageomics Catalog"
version: "5.0.1"
date-released: "2026-08-24"
authors:
- family-names: "Campolongo"
  given-names: "Elizabeth G."
repository-code: "https://github.com/Imageomics/catalog"
`,
    '.zenodo.json': JSON.stringify({
      title: 'Imageomics Catalog',
      version: '5.0.1',
      publication_date: '2026-08-24',
      creators: [{ name: 'Campolongo, Elizabeth G.' }],
    }),
  });

  assert.equal(warnings.some((warning) => warning.code === 'citation-file-invalid'), false);
  assert.equal(warnings.some((warning) => warning.code === 'zenodo-file-invalid'), false);
  assert.equal(warnings.some((warning) => warning.code === 'zenodo-file-warning'), true);
});

test('validateImportedMetadataFiles does not emit invalid-file warnings for valid metadata files', () => {
  const warnings = validateImportedMetadataFiles({
    'CITATION.cff': `cff-version: 1.2.0
title: "OpenCite"
version: "1.0.0"
date-released: "2026-07-12"
repository-code: "https://github.com/imageomics/opencite"
authors:
  - family-names: "Doe"
    given-names: "Jane"
`,
    '.zenodo.json': JSON.stringify({
      title: 'OpenCite',
      version: '1.0.0',
      publication_date: '2026-07-12',
      upload_type: 'software',
      creators: [{ name: 'Doe, Jane' }],
      grants: [{ id: '021nxhr62::2118240' }],
    }),
  });

  const invalidCodes = warnings
    .map((warning) => warning.code)
    .filter((code) => code === 'citation-file-invalid' || code === 'zenodo-file-invalid');

  assert.deepEqual(invalidCodes, []);
});

test('summarizeImportedMetadataFiles marks invalid citation file as not valid', () => {
  const summary = summarizeImportedMetadataFiles({
    'CITATION.cff': `cff-version: 1.2.0
title: "OpenCite"
version: ""
date-released: "2026-07-12"
`,
  });

  assert.equal(summary.citation.present, true);
  assert.equal(summary.citation.valid, false);
  assert.equal(summary.citation.path, 'CITATION.cff');
  assert.equal(summary.warnings.some((warning) => warning.code === 'citation-file-invalid'), true);
});

test('summarizeImportedMetadataFiles marks valid citation file as valid', () => {
  const summary = summarizeImportedMetadataFiles({
    'CITATION.cff': `cff-version: 1.2.0
title: "OpenCite"
version: "1.0.0"
date-released: "2026-07-12"
repository-code: "https://github.com/imageomics/opencite"
authors:
  - family-names: "Doe"
    given-names: "Jane"
`,
  });

  assert.equal(summary.citation.present, true);
  assert.equal(summary.citation.valid, true);
  assert.deepEqual(summary.citation.errors, []);
});

test('resolvePreferredCitationPath only recognizes canonical CITATION.cff', () => {
  const path = resolvePreferredCitationPath({
    'CITATION.cff': 'title: "Upper"',
    'citation.cff': 'title: "Lower"',
  });

  assert.equal(path, 'CITATION.cff');

  const lowercaseOnly = resolvePreferredCitationPath({
    'citation.cff': 'title: "Lower"',
  });

  assert.equal(lowercaseOnly, '');
});

test('summarizeImportedMetadataFiles ignores lowercase citation.cff files entirely', () => {
  const summary = summarizeImportedMetadataFiles({
    'CITATION.cff': `cff-version: 1.2.0
title: "Upper"
version: "1.0.0"
date-released: "2026-07-12"
repository-code: "https://github.com/imageomics/opencite"
`,
    'citation.cff': `cff-version: 1.2.0
title: "Lower"
version: "0.1.0"
date-released: "2025-01-01"
repository-code: "https://github.com/example/old"
`,
  });

  assert.equal(summary.citation.path, 'CITATION.cff');
  assert.equal(summary.warnings.some((warning) => warning.code === 'multiple-citation-files'), false);
});

test('importGithubMetadata inspects repository files by default and decodes UTF-8 citation content', async () => {
  const originalFetch = globalThis.fetch;
  const calledUrls = [];

  const citationText = `cff-version: 1.2.0\ntitle: "Café Tool"\nversion: "1.0.0"\ndate-released: "2025-01-02"\nrepository-code: "https://github.com/test-owner/test-repo"\nauthors:\n  - family-names: "Doe"\n    given-names: "Jane"\n`;
  const citationBase64 = Buffer.from(citationText, 'utf8').toString('base64');

  globalThis.fetch = async (url) => {
    const value = String(url);
    calledUrls.push(value);

    if (value.endsWith('/repos/test-owner/test-repo')) {
      return Response.json({
        name: 'test-repo',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        license: { spdx_id: 'MIT' },
        created_at: '2025-01-01T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/releases/latest')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.endsWith('/repos/test-owner/test-repo/commits?per_page=1&sha=main')) {
      return Response.json([{ commit: { committer: { date: '2025-01-02T00:00:00Z' } } }]);
    }

    if (value.endsWith('/repos/test-owner/test-repo/branches/main')) {
      return Response.json({ name: 'main' });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/CITATION.cff?ref=main')) {
      return Response.json({ encoding: 'base64', content: citationBase64 });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.includes('/repos/test-owner/test-repo/contributors?')) {
      return Response.json([]);
    }

    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo');

    assert.equal(result.errors.length, 0);
    assert.equal(result.metadata.title, 'Café Tool');
    assert.equal(result.metadata.repositoryCode, 'https://github.com/test-owner/test-repo');
    assert.equal(calledUrls.some((value) => value.includes('/contents/CITATION.cff?ref=main')), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata uses the default automatic credit limit for a blank option', async () => {
  const originalFetch = globalThis.fetch;
  const jsonResponse = (data) => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: { get: () => null },
    text: async () => JSON.stringify(data),
  });
  globalThis.fetch = async (url) => {
    const value = String(url);
    if (value.endsWith('/repos/test-owner/test-repo')) {
      return jsonResponse({
        name: 'test-repo',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        created_at: '2025-01-01T00:00:00Z',
      });
    }
    if (value.endsWith('/releases?per_page=1')) return jsonResponse([]);
    if (value.endsWith('/commits?per_page=100&sha=main')) return jsonResponse([]);
    if (value.endsWith('/commits?per_page=1&sha=main')) return jsonResponse([]);
    if (value.includes('/contributors?')) {
      return jsonResponse(Array.from({ length: 25 }, (_, index) => ({
        login: `author-${index}`,
        type: 'User',
        contributions: 25 - index,
      })));
    }
    const profileMatch = value.match(/\/users\/author-(\d+)$/);
    if (profileMatch) {
      return jsonResponse({
        login: `author-${profileMatch[1]}`,
        type: 'User',
        name: `Author Person ${String.fromCharCode(65 + Number(profileMatch[1]))}`,
      });
    }
    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo', {
      inspectRepositoryFiles: false,
      lookupExternalDoi: false,
      contributorFallbackLimit: '',
    });

    assert.equal(result.errors.length, 0);
    assert.equal(result.authorCandidates.filter((candidate) => candidate.autoSelected).length, 5);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata checks the release list instead of hitting the 404-prone latest-release endpoint', async () => {
  const originalFetch = globalThis.fetch;
  const calledUrls = [];

  globalThis.fetch = async (url) => {
    const value = String(url);
    calledUrls.push(value);

    if (value.endsWith('/repos/test-owner/test-repo')) {
      return Response.json({
        name: 'test-repo',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        license: { spdx_id: 'MIT' },
        created_at: '2025-01-01T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/releases?per_page=1')) {
      return Response.json([]);
    }

    if (value.endsWith('/repos/test-owner/test-repo/commits?per_page=1&sha=main')) {
      return Response.json([{ commit: { committer: { date: '2025-01-02T00:00:00Z' } } }]);
    }

    if (value.includes('/repos/test-owner/test-repo/contributors?')) {
      return Response.json([]);
    }

    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo');

    assert.equal(result.errors.length, 0);
    assert.equal(result.metadata.version, '');
    assert.equal(calledUrls.some((value) => value.endsWith('/repos/test-owner/test-repo/releases?per_page=1')), true);
    assert.equal(calledUrls.some((value) => value.endsWith('/repos/test-owner/test-repo/releases/latest')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata prefers CITATION.cff version over latest release tag', async () => {
  const originalFetch = globalThis.fetch;

  const citationText = `cff-version: 1.2.0\ntitle: "OpenCite"\nversion: "2.0.0"\ndate-released: "2025-01-02"\nrepository-code: "https://github.com/test-owner/test-repo"\nauthors:\n  - family-names: "Doe"\n    given-names: "Jane"\n`;
  const citationBase64 = Buffer.from(citationText, 'utf8').toString('base64');

  globalThis.fetch = async (url) => {
    const value = String(url);

    if (value.endsWith('/repos/test-owner/test-repo')) {
      return Response.json({
        name: 'test-repo',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        license: { spdx_id: 'MIT' },
        created_at: '2025-01-01T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/releases/latest')) {
      return Response.json({
        tag_name: 'v1.5.0',
        published_at: '2025-01-03T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/branches/main')) {
      return Response.json({ name: 'main' });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/CITATION.cff?ref=main')) {
      return Response.json({ encoding: 'base64', content: citationBase64 });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.includes('/repos/test-owner/test-repo/contributors?')) {
      return Response.json([]);
    }

    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo');

    assert.equal(result.errors.length, 0);
    assert.equal(result.metadata.version, '2.0.0');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata does not emit commit-based fallback warning when primary citation authors exist', async () => {
  const originalFetch = globalThis.fetch;

  const citationText = `cff-version: 1.2.0\ntitle: "OpenCite"\nversion: "1.0.0"\ndate-released: "2025-01-02"\nrepository-code: "https://github.com/test-owner/test-repo"\nauthors:\n  - family-names: "Doe"\n    given-names: "Jane"\n`;
  const citationBase64 = Buffer.from(citationText, 'utf8').toString('base64');

  globalThis.fetch = async (url) => {
    const value = String(url);

    if (value.endsWith('/repos/test-owner/test-repo')) {
      return Response.json({
        name: 'test-repo',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        license: { spdx_id: 'MIT' },
        created_at: '2025-01-01T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/releases/latest')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.endsWith('/repos/test-owner/test-repo/commits?per_page=1&sha=main')) {
      return Response.json([{ commit: { committer: { date: '2025-01-02T00:00:00Z' } } }]);
    }

    if (value.endsWith('/repos/test-owner/test-repo/branches/main')) {
      return Response.json({ name: 'main' });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/CITATION.cff?ref=main')) {
      return Response.json({ encoding: 'base64', content: citationBase64 });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.includes('/repos/test-owner/test-repo/contributors?')) {
      return Response.json([{ login: 'janedoe', type: 'User' }]);
    }

    if (value.endsWith('/users/janedoe')) {
      return Response.json({
        login: 'janedoe',
        type: 'User',
        name: 'Jane Doe',
        company: 'Imageomics',
        html_url: 'https://github.com/janedoe',
      });
    }

    if (value.endsWith('/users/janedoe/social_accounts')) {
      return Response.json([]);
    }

    if (value === 'https://github.com/janedoe') {
      return new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    }

    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo', {
      contributorFallbackLimit: 5,
    });

    assert.equal(result.errors.length, 0);
    assert.equal(result.metadata.authors.length > 0, true);
    assert.equal(result.warnings.some((warning) => warning.code === 'commit-based-fallback'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata deduplicates duplicate authors imported from CITATION.cff', async () => {
  const originalFetch = globalThis.fetch;

  const citationText = `cff-version: 1.2.0\ntitle: "OpenCite"\nversion: "1.0.0"\ndate-released: "2025-01-02"\nrepository-code: "https://github.com/test-owner/test-repo"\nauthors:\n  - family-names: "Doe"\n    given-names: "Jane"\n  - family-names: "doe"\n    given-names: "jane"\n`;
  const citationBase64 = Buffer.from(citationText, 'utf8').toString('base64');

  globalThis.fetch = async (url) => {
    const value = String(url);

    if (value.endsWith('/repos/test-owner/test-repo')) {
      return Response.json({
        name: 'test-repo',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        license: { spdx_id: 'MIT' },
        created_at: '2025-01-01T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/releases/latest')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.endsWith('/repos/test-owner/test-repo/commits?per_page=1&sha=main')) {
      return Response.json([{ commit: { committer: { date: '2025-01-02T00:00:00Z' } } }]);
    }

    if (value.endsWith('/repos/test-owner/test-repo/branches/main')) {
      return Response.json({ name: 'main' });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/CITATION.cff?ref=main')) {
      return Response.json({ encoding: 'base64', content: citationBase64 });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.includes('/repos/test-owner/test-repo/contributors?')) {
      return Response.json([]);
    }

    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo');

    assert.equal(result.errors.length, 0);
    assert.equal(result.metadata.authors.length, 1);
    assert.equal(result.metadata.authors[0].givenNames, 'Jane');
    assert.equal(result.metadata.authors[0].familyNames, 'Doe');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata preserves citation authors when CITATION.cff is invalid but parseable', async () => {
  const originalFetch = globalThis.fetch;

  const citationText = `cff-version: 1.2.0\ntitle: "OpenCite"\nversion: "1.0.0"\ndate-released: "2025-99-99"\nrepository-code: "https://github.com/test-owner/test-repo"\nauthors:\n  - family-names: "Doe"\n    given-names: "Jane"\n  - family-names: "Smith"\n    given-names: "John"\n`;
  const citationBase64 = Buffer.from(citationText, 'utf8').toString('base64');

  globalThis.fetch = async (url) => {
    const value = String(url);

    if (value.endsWith('/repos/test-owner/test-repo')) {
      return Response.json({
        name: 'test-repo',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        license: { spdx_id: 'MIT' },
        created_at: '2025-01-01T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/releases/latest')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.endsWith('/repos/test-owner/test-repo/commits?per_page=1&sha=main')) {
      return Response.json([{ commit: { committer: { date: '2025-01-02T00:00:00Z' } } }]);
    }

    if (value.endsWith('/repos/test-owner/test-repo/branches/main')) {
      return Response.json({ name: 'main' });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/CITATION.cff?ref=main')) {
      return Response.json({ encoding: 'base64', content: citationBase64 });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.includes('/repos/test-owner/test-repo/contributors?')) {
      return Response.json([]);
    }

    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo');

    assert.equal(result.errors.length, 0);
    assert.equal(result.warnings.some((warning) => warning.code === 'citation-file-skipped'), true);
    assert.equal(result.metadata.authors.some((author) => author.givenNames === 'Jane' && author.familyNames === 'Doe'), true);
    assert.equal(result.metadata.authors.some((author) => author.givenNames === 'John' && author.familyNames === 'Smith'), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata ignores invalid CITATION.cff non-author fields but still uses repository/release fallback metadata', async () => {
  const originalFetch = globalThis.fetch;

  const citationText = `cff-version: 1.2.0\ntitle: "Incorrect Title"\nversion: "9.9.9"\ndate-released: "2025-99-99"\nrepository-code: "https://github.com/other/repo"\nlicense: "Apache-2.0"\nauthors:\n  - family-names: "Doe"\n    given-names: "Jane"\n`;
  const citationBase64 = Buffer.from(citationText, 'utf8').toString('base64');

  globalThis.fetch = async (url) => {
    const value = String(url);

    if (value.endsWith('/repos/test-owner/test-repo')) {
      return Response.json({
        name: 'repo-fallback-name',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        license: { spdx_id: 'MIT' },
        description: 'Repository description fallback',
        created_at: '2025-01-01T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/releases?per_page=1')) {
      return Response.json([{
        tag_name: 'v1.5.0',
        published_at: '2025-01-03T00:00:00Z',
      }]);
    }

    if (value.endsWith('/repos/test-owner/test-repo/branches/main')) {
      return Response.json({ name: 'main' });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/CITATION.cff?ref=main')) {
      return Response.json({ encoding: 'base64', content: citationBase64 });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.includes('/repos/test-owner/test-repo/contributors?')) {
      return Response.json([]);
    }

    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo');

    assert.equal(result.errors.length, 0);
    assert.equal(result.warnings.some((warning) => warning.code === 'citation-file-invalid'), true);
    assert.equal(result.warnings.some((warning) => warning.code === 'citation-file-skipped'), true);
    assert.equal(result.metadata.title, 'repo-fallback-name');
    assert.equal(result.metadata.version, 'v1.5.0');
    assert.equal(result.metadata.license, 'MIT');
    assert.equal(result.metadata.authors.some((author) => author.givenNames === 'Jane' && author.familyNames === 'Doe'), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata ignores invalid .zenodo.json and still uses repository/release fallback metadata', async () => {
  const originalFetch = globalThis.fetch;

  const zenodoText = JSON.stringify({
    title: 'Broken Zenodo Title',
    version: '',
    publication_date: '2025-13-40',
    creators: [],
    grants: [{ id: 'invalid' }],
  });
  const zenodoBase64 = Buffer.from(zenodoText, 'utf8').toString('base64');

  globalThis.fetch = async (url) => {
    const value = String(url);

    if (value.endsWith('/repos/test-owner/test-repo')) {
      return Response.json({
        name: 'repo-fallback-name',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: ['citation'],
        license: { spdx_id: 'MIT' },
        description: 'Repository description fallback',
        created_at: '2025-01-01T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/releases?per_page=1')) {
      return Response.json([{
        tag_name: 'v2.1.0',
        published_at: '2025-02-03T00:00:00Z',
      }]);
    }

    if (value.endsWith('/repos/test-owner/test-repo/branches/main')) {
      return Response.json({ name: 'main' });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/.zenodo.json?ref=main')) {
      return Response.json({ encoding: 'base64', content: zenodoBase64 });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.includes('/repos/test-owner/test-repo/contributors?')) {
      return Response.json([]);
    }

    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo');

    assert.equal(result.errors.length, 0);
    assert.equal(result.warnings.some((warning) => warning.code === 'zenodo-file-invalid'), true);
    assert.equal(result.warnings.some((warning) => warning.code === 'zenodo-file-skipped'), true);
    assert.equal(result.metadata.title, 'repo-fallback-name');
    assert.equal(result.metadata.version, 'v2.1.0');
    assert.equal(result.metadata.publicationDate, '2025-02-03');
    assert.equal(result.metadata.repositoryCode, 'https://github.com/test-owner/test-repo');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata offers contributors as unchecked candidates when citation authors exist', async () => {
  const originalFetch = globalThis.fetch;

  const citationText = `cff-version: 1.2.0\ntitle: "OpenCite"\nversion: "1.0.0"\ndate-released: "2025-01-02"\nrepository-code: "https://github.com/test-owner/test-repo"\nauthors:\n  - family-names: "Doe"\n    given-names: "Jane"\n  - family-names: "Bradley"\n    given-names: "John"\n  - family-names: "Lapp"\n    given-names: "Hilmar"\n`;
  const citationBase64 = Buffer.from(citationText, 'utf8').toString('base64');

  globalThis.fetch = async (url) => {
    const value = String(url);

    if (value.endsWith('/repos/test-owner/test-repo')) {
      return Response.json({
        name: 'test-repo',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        license: { spdx_id: 'MIT' },
        created_at: '2025-01-01T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/releases/latest')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.endsWith('/repos/test-owner/test-repo/commits?per_page=1&sha=main')) {
      return Response.json([{ commit: { committer: { date: '2025-01-02T00:00:00Z' } } }]);
    }

    if (value.endsWith('/repos/test-owner/test-repo/branches/main')) {
      return Response.json({ name: 'main' });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/CITATION.cff?ref=main')) {
      return Response.json({ encoding: 'base64', content: citationBase64 });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.includes('/repos/test-owner/test-repo/contributors?')) {
      return Response.json([
        { login: 'janedoe', type: 'User' },
        { login: 'johnbradley', type: 'User' },
        { login: 'hlapp', type: 'User' },
        { login: 'johnsmith', type: 'User' },
      ]);
    }

    if (value.endsWith('/users/johnbradley') || value.endsWith('/users/hlapp')) {
      return Response.json({ message: 'API rate limit exceeded' }, { status: 403 });
    }

    if (value.endsWith('/users/janedoe')) {
      return Response.json({
        login: 'janedoe',
        type: 'User',
        name: 'Jane Doe',
        company: 'Imageomics',
        html_url: 'https://github.com/janedoe',
      });
    }

    if (value.endsWith('/users/johnsmith')) {
      return Response.json({
        login: 'johnsmith',
        type: 'User',
        name: 'John Smith',
        company: 'Imageomics',
        html_url: 'https://github.com/johnsmith',
      });
    }

    if (value.endsWith('/users/janedoe/social_accounts') || value.endsWith('/users/johnsmith/social_accounts')) {
      return Response.json([]);
    }

    if (value === 'https://github.com/janedoe' || value === 'https://github.com/johnsmith') {
      return new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    }

    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo', {
      contributorFallbackLimit: 5,
    });

    assert.equal(result.errors.length, 0);
    assert.deepEqual(result.metadata.authors.map((author) => `${author.givenNames} ${author.familyNames}`), [
      'Jane Doe', 'John Bradley', 'Hilmar Lapp',
    ]);
    const john = result.authorCandidates.find((candidate) => candidate.givenNames === 'John' && candidate.familyNames === 'Smith');
    assert.ok(john);
    assert.equal(john.autoSelected, false);
    assert.equal(result.authorCandidates.some((candidate) => candidate.autoSelected), false);
    const note = result.warnings.find((warning) => warning.code === 'contributors-not-auto-credited');
    assert.ok(note);
    assert.match(note.message, /^Review GitHub author candidates; 1 GitHub contributor\(s\) are not listed in repository metadata files: John Smith\.$/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata preserves ORCIDs when contributors have no real profile name', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (url) => {
    const value = String(url);

    if (value.endsWith('/repos/test-owner/test-repo')) {
      return Response.json({
        name: 'test-repo',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        license: { spdx_id: 'MIT' },
        created_at: '2025-01-01T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/releases/latest')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.endsWith('/repos/test-owner/test-repo/commits?per_page=100&sha=main')) {
      return Response.json([
        {
          commit: {
            committer: { date: '2025-01-02T00:00:00Z' },
            message: 'Implement feature',
          },
        },
      ]);
    }

    if (value.endsWith('/repos/test-owner/test-repo/branches/main')) {
      return Response.json({ name: 'main' });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.includes('/repos/test-owner/test-repo/contributors?')) {
      return Response.json([
        { login: 'jane-doe-42', type: 'User' },
        { login: 'hlapp', type: 'User' },
        { login: 'johnbradley', type: 'User' },
      ]);
    }

    if (value.endsWith('/users/jane-doe-42')) {
      return Response.json({
        login: 'jane-doe-42',
        type: 'User',
        name: '',
        blog: 'https://orcid.org/0000-0002-1825-0097',
        html_url: 'https://github.com/jane-doe-42',
      });
    }

    if (value.endsWith('/users/hlapp') || value.endsWith('/users/johnbradley')) {
      const login = value.split('/').at(-1);
      return Response.json({ login, type: 'User', name: login === 'hlapp' ? '' : 'JohnBradley' });
    }

    if (value.endsWith('/users/jane-doe-42/social_accounts') || value.endsWith('/users/hlapp/social_accounts') || value.endsWith('/users/johnbradley/social_accounts')) {
      return Response.json([]);
    }

    if (value === 'https://github.com/jane-doe-42') {
      return new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    }

    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo', {
      contributorFallbackLimit: 5,
    });

    assert.equal(result.errors.length, 0);
    assert.equal(result.metadata.authors.some((author) => /jane|doe/i.test(author.givenNames ?? '') || /jane|doe/i.test(author.familyNames ?? '')), false);
    assert.equal(result.metadata.authors.length, 1);
    assert.equal(result.metadata.authors[0].givenNames, '');
    assert.equal(result.metadata.authors[0].familyNames, '');
    assert.equal(result.metadata.authors[0].orcid, 'https://orcid.org/0000-0002-1825-0097');
    assert.equal(result.authorCandidates.length, 1);
    assert.equal(result.authorCandidates[0].login, 'jane-doe-42');
    assert.equal(result.authorCandidates[0].autoSelected, true);
    assert.equal(result.warnings.some((warning) => warning.code === 'contributor-names-unavailable'), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('contributor-names-unavailable counts only contributors still unnamed after commit history', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (url) => {
    const value = String(url);

    if (value.endsWith('/repos/test-owner/test-repo')) {
      return Response.json({
        name: 'test-repo',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        license: { spdx_id: 'MIT' },
        created_at: '2025-01-01T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/releases/latest')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.endsWith('/repos/test-owner/test-repo/commits?per_page=100&sha=main')) {
      return Response.json([
        {
          author: { login: 'hlapp', type: 'User' },
          commit: {
            author: { name: 'Hilmar Lapp', date: '2025-01-02T00:00:00Z' },
            committer: { date: '2025-01-02T00:00:00Z' },
            message: 'Implement feature',
          },
        },
      ]);
    }

    if (value.endsWith('/repos/test-owner/test-repo/branches/main')) {
      return Response.json({ name: 'main' });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.includes('/repos/test-owner/test-repo/contributors?')) {
      return Response.json([
        { login: 'jane-doe-42', type: 'User' },
        { login: 'hlapp', type: 'User' },
        { login: 'johnbradley', type: 'User' },
      ]);
    }

    if (value.endsWith('/users/jane-doe-42')) {
      return Response.json({
        login: 'jane-doe-42',
        type: 'User',
        name: '',
        blog: 'https://orcid.org/0000-0002-1825-0097',
        html_url: 'https://github.com/jane-doe-42',
      });
    }

    if (value.endsWith('/users/hlapp') || value.endsWith('/users/johnbradley')) {
      const login = value.split('/').at(-1);
      return Response.json({ login, type: 'User', name: login === 'hlapp' ? '' : 'JohnBradley' });
    }

    if (value.endsWith('/users/jane-doe-42/social_accounts') || value.endsWith('/users/hlapp/social_accounts') || value.endsWith('/users/johnbradley/social_accounts')) {
      return Response.json([]);
    }

    if (value === 'https://github.com/jane-doe-42') {
      return new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    }

    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo', {
      contributorFallbackLimit: 5,
    });

    assert.equal(result.errors.length, 0);
    assert.ok(result.authorCandidates.some((candidate) => candidate.login === 'hlapp' && candidate.familyNames === 'Lapp'));
    const namesWarning = result.warnings.find((warning) => warning.code === 'contributor-names-unavailable');
    assert.match(namesWarning?.message ?? '', /names for 2 GitHub contributor/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata excludes AI bot co-authors and contributor accounts while keeping real people', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (url) => {
    const value = String(url);

    if (value.endsWith('/repos/test-owner/test-repo')) {
      return Response.json({
        name: 'test-repo',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        license: { spdx_id: 'MIT' },
        created_at: '2025-01-01T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/releases/latest')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.endsWith('/repos/test-owner/test-repo/commits?per_page=100&sha=main')) {
      return Response.json([
        {
          commit: {
            committer: { date: '2025-01-02T00:00:00Z' },
            message: 'Implement feature\n\nCo-authored-by: Net <net@example.com>\nCo-authored-by: GitHub Copilot <copilot@github.com>\nCo-authored-by: Copilot Coding Agent <copilot@github.com>\nCo-authored-by: Claude Fable 5 <claude@example.com>\nCo-authored-by: Gemini Code Assist <gemini@example.com>\nCo-authored-by: Cursor Agent <cursor@example.com>\nCo-authored-by: ChatGPT <chatgpt@example.com>',
          },
        },
      ]);
    }

    if (value.endsWith('/repos/test-owner/test-repo/branches/main')) {
      return Response.json({ name: 'main' });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.includes('/repos/test-owner/test-repo/contributors?')) {
      return Response.json([
        { login: 'claude-code', type: 'User' },
        { login: 'copilot-swe-agent', type: 'User' },
        { login: 'automation-COPILOT', type: 'User' },
        { login: 'gemini-code-assist', type: 'User' },
        { login: 'cursor-agent', type: 'User' },
        { login: 'profile-helper', type: 'User' },
        { login: 'alice-example', type: 'User' },
      ]);
    }

    if (value.endsWith('/users/claude-code')) {
      return Response.json({
        login: 'claude-code',
        type: 'User',
        name: 'Claude Code',
        html_url: 'https://github.com/claude-code',
      });
    }

    if (value.endsWith('/users/copilot-swe-agent')) {
      return Response.json({
        login: 'copilot-swe-agent',
        type: 'User',
        name: 'GitHub Copilot',
        html_url: 'https://github.com/copilot-swe-agent',
      });
    }

    if (value.endsWith('/users/gemini-code-assist')) {
      return Response.json({
        login: 'gemini-code-assist',
        type: 'User',
        name: 'Gemini Code Assist',
        html_url: 'https://github.com/gemini-code-assist',
      });
    }

    if (value.endsWith('/users/cursor-agent')) {
      return Response.json({
        login: 'cursor-agent',
        type: 'User',
        name: 'Cursor Agent',
        html_url: 'https://github.com/cursor-agent',
      });
    }

    if (value.endsWith('/users/profile-helper')) {
      return Response.json({
        login: 'profile-helper',
        type: 'User',
        name: 'Mixed CoPiLoT Name',
        html_url: 'https://github.com/profile-helper',
      });
    }

    if (value.endsWith('/users/alice-example')) {
      return Response.json({
        login: 'alice-example',
        type: 'User',
        name: 'Alice Example',
        html_url: 'https://github.com/alice-example',
      });
    }

    if (value.endsWith('/users/claude-code/social_accounts') || value.endsWith('/users/copilot-swe-agent/social_accounts')) {
      return Response.json([]);
    }

    if (value.endsWith('/users/gemini-code-assist/social_accounts')) {
      return Response.json([]);
    }

    if (value.endsWith('/users/cursor-agent/social_accounts')) {
      return Response.json([]);
    }

    if (value.endsWith('/users/profile-helper/social_accounts') || value.endsWith('/users/alice-example/social_accounts')) {
      return Response.json([]);
    }

    if (value === 'https://github.com/claude-code' || value === 'https://github.com/copilot-swe-agent') {
      return new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    }

    if (value === 'https://github.com/gemini-code-assist') {
      return new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    }

    if (value === 'https://github.com/profile-helper' || value === 'https://github.com/alice-example') {
      return new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    }

    if (value === 'https://github.com/cursor-agent') {
      return new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    }

    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo', {
      contributorFallbackLimit: 7,
    });

    assert.equal(result.errors.length, 0);
    assert.equal(result.authorCandidates.some((author) => author.givenNames === 'Net' && !author.familyNames && !author.autoSelected), true);
    assert.equal(result.metadata.authors.some((author) => author.givenNames === 'Claude' && author.familyNames === 'Fable'), false);
    assert.equal(result.metadata.authors.some((author) => author.givenNames === 'GitHub' && author.familyNames === 'Copilot'), false);
    assert.equal(result.metadata.authors.some((author) => author.givenNames === 'Copilot' && author.familyNames === 'Coding Agent'), false);
    assert.equal(result.metadata.authors.some((author) => author.givenNames === 'Claude' && author.familyNames === 'Code'), false);
    assert.equal(result.metadata.authors.some((author) => author.givenNames === 'Mixed' && author.familyNames === 'CoPiLoT Name'), false);
    assert.equal(result.metadata.authors.some((author) => author.givenNames === 'Gemini' && author.familyNames === 'Code Assist'), false);
    assert.equal(result.metadata.authors.some((author) => /gemini/i.test(author.givenNames ?? '') || /gemini/i.test(author.familyNames ?? '')), false);
    assert.equal(result.metadata.authors.some((author) => author.givenNames === 'Cursor' && author.familyNames === 'Agent'), false);
    assert.equal(result.metadata.authors.some((author) => /chatgpt/i.test(author.givenNames ?? '') || /chatgpt/i.test(author.familyNames ?? '')), false);
    assert.equal(result.metadata.authors.some((author) => author.givenNames === 'Alice' && author.familyNames === 'Example'), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata ignores GitHub usernames in co-author names and prefers real names', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (url) => {
    const value = String(url);

    if (value.endsWith('/repos/test-owner/test-repo')) {
      return Response.json({
        name: 'test-repo',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        license: { spdx_id: 'MIT' },
        created_at: '2025-01-01T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/releases/latest')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.endsWith('/repos/test-owner/test-repo/commits?per_page=100&sha=main')) {
      return Response.json([
        {
          commit: {
            committer: { date: '2025-01-02T00:00:00Z' },
            message: 'Implement feature\n\nCo-authored-by: egrace479 <egrace479@example.com>\nCo-authored-by: Jane Doe <jane@example.com>',
          },
        },
      ]);
    }

    if (value.endsWith('/repos/test-owner/test-repo/branches/main')) {
      return Response.json({ name: 'main' });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.includes('/repos/test-owner/test-repo/contributors?')) {
      return Response.json([
        { login: 'egrace479', type: 'User' },
      ]);
    }

    if (value.endsWith('/users/egrace479')) {
      return Response.json({
        login: 'egrace479',
        type: 'User',
        name: 'Elizabeth Campolongo',
        html_url: 'https://github.com/egrace479',
      });
    }

    if (value.endsWith('/users/egrace479/social_accounts')) {
      return Response.json([]);
    }

    if (value === 'https://github.com/egrace479') {
      return new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    }

    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo', {
      contributorFallbackLimit: 5,
    });

    assert.equal(result.errors.length, 0);
    assert.equal(result.authorCandidates.some((author) => author.givenNames === 'Jane' && author.familyNames === 'Doe' && !author.autoSelected), true);
    assert.equal(result.metadata.authors.some((author) => author.givenNames === 'Elizabeth' && author.familyNames === 'Campolongo'), true);
    assert.equal(result.metadata.authors.some((author) => /^egrace/i.test(author.givenNames ?? '') || /^egrace/i.test(author.familyNames ?? '')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata prefers commit co-author names over username fallback values', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (url) => {
    const value = String(url);

    if (value.endsWith('/repos/test-owner/test-repo')) {
      return Response.json({
        name: 'test-repo',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        license: { spdx_id: 'MIT' },
        created_at: '2025-01-01T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/releases/latest')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.endsWith('/repos/test-owner/test-repo/commits?per_page=100&sha=main')) {
      return Response.json([
        {
          commit: {
            committer: { date: '2025-01-02T00:00:00Z' },
            message: 'Implement feature\n\nCo-authored-by: Jane Doe <jane@example.com>',
          },
        },
      ]);
    }

    if (value.endsWith('/repos/test-owner/test-repo/branches/main')) {
      return Response.json({ name: 'main' });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.includes('/repos/test-owner/test-repo/contributors?')) {
      return Response.json([
        { login: 'jane-doe-42', type: 'User' },
      ]);
    }

    if (value.endsWith('/users/jane-doe-42')) {
      return Response.json({
        login: 'jane-doe-42',
        type: 'User',
        name: '',
        html_url: 'https://github.com/jane-doe-42',
      });
    }

    if (value.endsWith('/users/jane-doe-42/social_accounts')) {
      return Response.json([]);
    }

    if (value === 'https://github.com/jane-doe-42') {
      return new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    }

    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo', {
      contributorFallbackLimit: 5,
    });

    assert.equal(result.errors.length, 0);
    assert.equal(result.authorCandidates.some((author) => author.givenNames === 'Jane' && author.familyNames === 'Doe' && !author.autoSelected), true);
    assert.equal(result.metadata.authors.some((author) => /jane-doe-42/i.test(author.givenNames ?? '') || /jane-doe-42/i.test(author.familyNames ?? '')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata includes co-authored contributor names from commit messages', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (url) => {
    const value = String(url);

    if (value.endsWith('/repos/test-owner/test-repo')) {
      return Response.json({
        name: 'test-repo',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        license: { spdx_id: 'MIT' },
        created_at: '2025-01-01T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/releases/latest')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.endsWith('/repos/test-owner/test-repo/commits?per_page=100&sha=main')) {
      return Response.json([
        {
          commit: {
            committer: { date: '2025-01-02T00:00:00Z' },
            message: 'Implement feature\n\nCo-authored-by: Net <net@example.com>',
          },
        },
      ]);
    }

    if (value.endsWith('/repos/test-owner/test-repo/branches/main')) {
      return Response.json({ name: 'main' });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.includes('/repos/test-owner/test-repo/contributors?')) {
      return Response.json([
        { login: 'claude-code', type: 'User' },
      ]);
    }

    if (value.endsWith('/users/claude-code')) {
      return Response.json({
        login: 'claude-code',
        type: 'User',
        name: 'Claude Code',
        html_url: 'https://github.com/claude-code',
      });
    }

    if (value.endsWith('/users/claude-code/social_accounts')) {
      return Response.json([]);
    }

    if (value === 'https://github.com/claude-code') {
      return new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    }

    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo', {
      contributorFallbackLimit: 5,
    });

    assert.equal(result.errors.length, 0);
    assert.equal(result.authorCandidates.some((author) => author.givenNames === 'Net' && !author.familyNames && !author.autoSelected), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata includes co-authored contributor names from recent history when the newest commit has no co-author', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (url) => {
    const value = String(url);

    if (value.endsWith('/repos/test-owner/test-repo')) {
      return Response.json({
        name: 'test-repo',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        license: { spdx_id: 'MIT' },
        created_at: '2025-01-01T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/releases/latest')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.endsWith('/repos/test-owner/test-repo/commits?per_page=100&sha=main')) {
      return Response.json([
        {
          commit: {
            committer: { date: '2025-01-02T00:00:00Z' },
            message: 'Add link to event and data',
          },
        },
        {
          commit: {
            committer: { date: '2025-01-01T00:00:00Z' },
            message: 'Label Interface (#2)\n\nCo-authored-by: Net Zhang <zhang.11091@osu.edu>',
          },
        },
      ]);
    }

    if (value.endsWith('/repos/test-owner/test-repo/commits?per_page=1&sha=main')) {
      return Response.json([
        {
          commit: {
            committer: { date: '2025-01-02T00:00:00Z' },
            message: 'Add link to event and data',
          },
        },
      ]);
    }

    if (value.endsWith('/repos/test-owner/test-repo/branches/main')) {
      return Response.json({ name: 'main' });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.includes('/repos/test-owner/test-repo/contributors?')) {
      return Response.json([]);
    }

    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo', {
      contributorFallbackLimit: 5,
    });

    assert.equal(result.errors.length, 0);
    assert.equal(result.authorCandidates.some((author) => author.givenNames === 'Net' && author.familyNames === 'Zhang' && !author.autoSelected), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata includes co-authored contributor names when a release already exists', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (url) => {
    const value = String(url);

    if (value.endsWith('/repos/test-owner/test-repo')) {
      return Response.json({
        name: 'test-repo',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        license: { spdx_id: 'MIT' },
        created_at: '2025-01-01T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/releases/latest')) {
      return Response.json({
        tag_name: 'v1.0.0',
        published_at: '2025-01-03T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/commits?per_page=100&sha=main')) {
      return Response.json([
        {
          commit: {
            committer: { date: '2025-01-02T00:00:00Z' },
            message: 'Implement feature\n\nCo-authored-by: Net Zhang <net@example.com>',
          },
        },
        {
          commit: {
            committer: { date: '2025-01-01T00:00:00Z' },
            message: 'Earlier feature\n\nCo-authored-by: Claude Fable 5 <claude@example.com>',
          },
        },
      ]);
    }

    if (value.includes('/repos/test-owner/test-repo/contents/')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.includes('/repos/test-owner/test-repo/contributors?')) {
      return Response.json([
        { login: 'claude-code', type: 'User' },
      ]);
    }

    if (value.endsWith('/users/claude-code')) {
      return Response.json({
        login: 'claude-code',
        type: 'User',
        name: 'Claude Code',
        html_url: 'https://github.com/claude-code',
      });
    }

    if (value.endsWith('/users/claude-code/social_accounts')) {
      return Response.json([]);
    }

    if (value === 'https://github.com/claude-code') {
      return new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    }

    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo', {
      contributorFallbackLimit: 5,
    });

    assert.equal(result.errors.length, 0);
    assert.equal(result.authorCandidates.some((author) => author.givenNames === 'Net' && author.familyNames === 'Zhang' && !author.autoSelected), true);
    assert.equal(result.metadata.authors.some((author) => author.givenNames === 'Claude' && author.familyNames === 'Fable'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata preserves metadata author order before contributor authors', async () => {
  const originalFetch = globalThis.fetch;

  const citationText = `cff-version: 1.2.0\ntitle: "OpenCite"\nversion: "1.0.0"\ndate-released: "2025-01-02"\nrepository-code: "https://github.com/test-owner/test-repo"\nauthors:\n  - family-names: "Doe"\n    given-names: "Jane"\n  - family-names: "Smith"\n    given-names: "John"\n`;
  const citationBase64 = Buffer.from(citationText, 'utf8').toString('base64');

  globalThis.fetch = async (url) => {
    const value = String(url);

    if (value.endsWith('/repos/test-owner/test-repo')) {
      return Response.json({
        name: 'test-repo',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        license: { spdx_id: 'MIT' },
        created_at: '2025-01-01T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/releases/latest')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.endsWith('/repos/test-owner/test-repo/commits?per_page=1&sha=main')) {
      return Response.json([{ commit: { committer: { date: '2025-01-02T00:00:00Z' } } }]);
    }

    if (value.endsWith('/repos/test-owner/test-repo/branches/main')) {
      return Response.json({ name: 'main' });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/CITATION.cff?ref=main')) {
      return Response.json({ encoding: 'base64', content: citationBase64 });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.includes('/repos/test-owner/test-repo/contributors?')) {
      return Response.json([
        { login: 'johnsmith', type: 'User' },
        { login: 'janedoe', type: 'User' },
      ]);
    }

    if (value.endsWith('/users/janedoe')) {
      return Response.json({
        login: 'janedoe',
        type: 'User',
        name: 'Jane Doe',
        company: 'Imageomics',
        html_url: 'https://github.com/janedoe',
      });
    }

    if (value.endsWith('/users/johnsmith')) {
      return Response.json({
        login: 'johnsmith',
        type: 'User',
        name: 'John Smith',
        company: 'Imageomics',
        html_url: 'https://github.com/johnsmith',
      });
    }

    if (value.endsWith('/users/janedoe/social_accounts') || value.endsWith('/users/johnsmith/social_accounts')) {
      return Response.json([]);
    }

    if (value === 'https://github.com/janedoe' || value === 'https://github.com/johnsmith') {
      return new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    }

    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo', {
      contributorFallbackLimit: 5,
    });

    assert.equal(result.errors.length, 0);
    assert.equal(result.metadata.authors.length >= 2, true);
    assert.equal(result.metadata.authors[0].givenNames, 'Jane');
    assert.equal(result.metadata.authors[0].familyNames, 'Doe');
    assert.equal(result.metadata.authors[1].givenNames, 'John');
    assert.equal(result.metadata.authors[1].familyNames, 'Smith');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('mergeMetadata preserves primary author order before selected contributors', () => {
  const metadata = mergeMetadata({
    citation: {
      authors: [
        { givenNames: 'Jane', familyNames: 'Doe' },
        { givenNames: 'John', familyNames: 'Smith' },
      ],
    },
    contributors: [{ givenNames: 'Grace', familyNames: 'Hopper' }],
    contributorLookupAuthors: [
      { givenNames: 'John', familyNames: 'Smith' },
      { givenNames: 'Jane', familyNames: 'Doe' },
    ],
  });

  assert.deepEqual(metadata.authors.map((author) => `${author.givenNames} ${author.familyNames}`), [
    'Jane Doe',
    'John Smith',
    'Grace Hopper',
  ]);
});

test('mergeMetadata keeps a citation name instead of duplicating a unique contributor nickname', () => {
  const metadata = mergeMetadata({
    citation: {
      authors: [
        { givenNames: 'Matthew J.', familyNames: 'Thompson', orcid: '0000-0003-0583-8585' },
        { givenNames: 'Graham', familyNames: 'Taylor' },
      ],
    },
    contributors: [
      { givenNames: 'Matt', familyNames: 'Thompson' },
      { givenNames: 'Graham', familyNames: 'Taylor' },
      { givenNames: 'Ana', familyNames: 'Example' },
    ],
  });
  assert.deepEqual(metadata.authors.map((author) => `${author.givenNames} ${author.familyNames}`), [
    'Matthew J. Thompson', 'Graham Taylor', 'Ana Example',
  ]);
});

test('mergeMetadata fills missing details on a matched metadata author', () => {
  const metadata = mergeMetadata({
    citation: {
      authors: [{ givenNames: 'Matthew J.', familyNames: 'Thompson' }],
    },
    contributors: [{
      givenNames: 'Matt',
      familyNames: 'Thompson',
      orcid: '0000-0002-1825-0097',
      affiliation: 'Example University',
    }],
  });

  assert.equal(metadata.authors.length, 1);
  assert.equal(metadata.authors[0].givenNames, 'Matthew J.');
  assert.equal(metadata.authors[0].familyNames, 'Thompson');
  assert.equal(metadata.authors[0].orcid, 'https://orcid.org/0000-0002-1825-0097');
  assert.equal(metadata.authors[0].affiliation, 'Example University');
});

test('mergeMetadata preserves selected authors with different first names and the same initial', () => {
  const metadata = mergeMetadata({
    contributors: [
      { givenNames: 'Jane', familyNames: 'Doe' },
      { givenNames: 'John', familyNames: 'Doe' },
    ],
  });

  assert.deepEqual(metadata.authors.map((author) => `${author.givenNames} ${author.familyNames}`), [
    'Jane Doe',
    'John Doe',
  ]);
});

test('mergeMetadata checks selected contributors against the full candidate pool', () => {
  const jane = { givenNames: 'Jane', familyNames: 'Doe' };
  const john = { givenNames: 'John', familyNames: 'Doe' };
  const metadata = mergeMetadata({
    citation: {
      authors: [{ givenNames: 'J.', familyNames: 'Doe' }],
    },
    contributors: [jane],
    authorCandidates: [
      { ...jane, id: 'jane', login: 'jane' },
      { ...john, id: 'john', login: 'john' },
    ],
    contributorLookupAuthors: [],
  });

  assert.deepEqual(metadata.authors.map((author) => `${author.givenNames} ${author.familyNames}`), [
    'J. Doe',
    'Jane Doe',
  ]);
});

test('metadata authors are preserved even when commit candidates are ambiguous', () => {
  const metadata = mergeMetadata({
    citation: {
      authors: [
        { givenNames: 'J.', familyNames: 'Doe', orcid: '0000-0002-1825-0097' },
        { givenNames: 'Jane', familyNames: 'Doe' },
      ],
    },
    authorCandidates: [
      { givenNames: 'Jane', familyNames: 'Doe', id: 'jane' },
      { givenNames: 'John', familyNames: 'Doe', id: 'john' },
    ],
    contributorLookupAuthors: [],
  });

  assert.deepEqual(metadata.authors.map((author) => `${author.givenNames} ${author.familyNames}`), ['J. Doe', 'Jane Doe']);
  assert.equal(metadata.authors[0].orcid, 'https://orcid.org/0000-0002-1825-0097');
});

test('importGithubMetadata preserves repository authors when contributor dates are bounded', async () => {
  const originalFetch = globalThis.fetch;
  const citation = `cff-version: 1.2.0
title: "Example"
version: "1.0.0"
date-released: "2025-01-02"
authors:
  - family-names: "Example"
    given-names: "Alice"
    orcid: "https://orcid.org/0000-0002-1825-0097"
  - family-names: "Person"
    given-names: "Old"
`;
  const files = {
    'CITATION.cff': citation,
    '.zenodo.json': JSON.stringify({
      title: 'Example',
      version: '1.0.0',
      publication_date: '2025-01-02',
      creators: [{ name: 'Outside, Zenodo' }],
    }),
    'package.json': JSON.stringify({ author: 'Outside Package' }),
  };
  const fallbackFetch = createImporterFetch({
    filteredCommits: [
      {
        commit: {
          author: { name: 'Alice Example', date: '2020-06-01T00:00:00Z' },
          committer: { date: '2020-06-01T00:00:00Z' },
          message: 'Feature',
        },
        author: { login: 'alice', type: 'User' },
      },
      {
        commit: {
          author: { name: 'Old Person', date: '2019-01-01T00:00:00Z' },
          committer: { date: '2019-01-01T00:00:00Z' },
        },
        author: { login: 'old', type: 'User' },
      },
    ],
    contributors: [{ login: 'alice', type: 'User', contributions: 20 }],
  });
  globalThis.fetch = async (url) => {
    const value = String(url);
    if (value.endsWith('/branches/main')) return jsonResponse({ name: 'main' });
    if (value.includes('/git/trees/main?')) {
      return jsonResponse({ tree: Object.keys(files).map((path) => ({ path })) });
    }
    const fileMatch = value.match(/\/contents\/([^?]+)\?ref=main$/);
    if (fileMatch) {
      const content = files[decodeURIComponent(fileMatch[1])];
      return jsonResponse({ encoding: 'base64', content: Buffer.from(content).toString('base64') });
    }
    return fallbackFetch(url);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo', {
      contributorSince: '2020-01-01',
      contributorUntil: '2020-12-31',
      lookupExternalDoi: false,
    });

    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.metadata.authors.map((author) => `${author.givenNames} ${author.familyNames}`), [
      'Alice Example', 'Old Person', 'Zenodo Outside', 'Outside Package',
    ]);
    assert.equal(result.metadata.authors[0].orcid, 'https://orcid.org/0000-0002-1825-0097');
    assert.deepEqual(result.authorCandidates.map((author) => `${author.givenNames} ${author.familyNames}`), ['Alice Example']);
    const outsideRange = result.warnings.find((warning) => warning.code === 'metadata-authors-outside-range');
    assert.ok(outsideRange);
    assert.match(outsideRange.message, /^3 metadata author\(s\) remain credited but had no scanned commits from 2020-01-01 through 2020-12-31: Old Person, Zenodo Outside, Outside Package\.$/);
    assert.equal(result.warnings.some((warning) => warning.code === 'contributors-not-auto-credited'), false);

    const withoutBounds = await importGithubMetadata('https://github.com/test-owner/test-repo', { lookupExternalDoi: false });
    assert.deepEqual(withoutBounds.metadata.authors.map((author) => `${author.givenNames} ${author.familyNames}`), [
      'Alice Example', 'Old Person', 'Zenodo Outside', 'Outside Package',
    ]);
    assert.equal(withoutBounds.warnings.some((warning) => warning.code === 'metadata-authors-outside-range'), false);

    const emptyWindow = await importGithubMetadata('https://github.com/test-owner/test-repo', {
      contributorSince: '2030-01-01',
      lookupExternalDoi: false,
    });
    assert.deepEqual(emptyWindow.metadata.authors.map((author) => `${author.givenNames} ${author.familyNames}`), [
      'Alice Example', 'Old Person', 'Zenodo Outside', 'Outside Package',
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata does not count an ambiguous commit name as activity for multiple metadata authors', async () => {
  const originalFetch = globalThis.fetch;
  const citation = `cff-version: 1.2.0
title: "Example"
authors:
  - family-names: "Doe"
    given-names: "Jane"
  - family-names: "Doe"
    given-names: "John"
`;
  const baseFetch = createImporterFetch({
    filteredCommits: [
      {
        commit: {
          author: { name: 'J. Doe', date: '2024-06-01T00:00:00Z' },
          committer: { date: '2024-06-01T00:00:00Z' },
          message: 'Feature',
        },
        author: { login: 'jdoe', type: 'User' },
      },
    ],
    contributors: [{ login: 'jdoe', type: 'User', contributions: 10 }],
  });
  globalThis.fetch = async (url) => {
    const value = String(url);
    if (value.endsWith('/branches/main')) return jsonResponse({ name: 'main' });
    if (value.includes('/git/trees/main?')) return jsonResponse({ tree: [{ path: 'CITATION.cff' }] });
    if (value.endsWith('/contents/CITATION.cff?ref=main')) {
      return jsonResponse({ encoding: 'base64', content: Buffer.from(citation).toString('base64') });
    }
    if (value.endsWith('/users/jdoe')) return jsonResponse({ login: 'jdoe', type: 'User', name: 'J. Doe' });
    return baseFetch(url);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo', {
      contributorSince: '2024-01-01',
      lookupExternalDoi: false,
    });

    assert.deepEqual(result.errors, []);
    const outsideRange = result.warnings.find((warning) => warning.code === 'metadata-authors-outside-range');
    assert.ok(outsideRange);
    assert.match(outsideRange.message, /^2 metadata author\(s\) remain credited but had no scanned commits since 2024-01-01: Jane Doe, John Doe\.$/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata does not give a fallback author the ORCID of an out-of-range namesake', async () => {
  const originalFetch = globalThis.fetch;
  const baseFetch = createImporterFetch({
    filteredCommits: [
      {
        commit: {
          author: { name: 'Alex Smith', date: '2024-06-01T00:00:00Z' },
          committer: { date: '2024-06-01T00:00:00Z' },
          message: 'Feature',
        },
        author: { login: 'alex-recent', type: 'User' },
      },
    ],
    contributors: [
      { login: 'alex-upstream', type: 'User', contributions: 500 },
      { login: 'alex-recent', type: 'User', contributions: 10 },
    ],
  });
  globalThis.fetch = async (url) => {
    const value = String(url);
    if (value.endsWith('/users/alex-upstream')) {
      return jsonResponse({
        login: 'alex-upstream',
        type: 'User',
        name: 'Alex Smith',
        company: 'Upstream Lab',
        bio: 'ORCID: https://orcid.org/0000-0002-1825-0097',
      });
    }
    if (value.endsWith('/users/alex-recent')) {
      return jsonResponse({ login: 'alex-recent', type: 'User', name: 'Alex Smith' });
    }
    return baseFetch(url);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo', {
      inspectRepositoryFiles: false,
      contributorSince: '2024-01-01',
      lookupExternalDoi: false,
    });

    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.metadata.authors.map((author) => `${author.givenNames} ${author.familyNames}`), ['Alex Smith']);
    assert.equal(result.metadata.authors[0].orcid, '');
    assert.equal(result.metadata.authors[0].affiliation, '');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata does not auto-credit contributors when metadata authors exist and explains the date range', async () => {
  const originalFetch = globalThis.fetch;
  const citation = `cff-version: 1.2.0
title: "Example"
authors:
  - family-names: "Campolongo"
    given-names: "Elizabeth G."
  - family-names: "Thompson"
    given-names: "Matthew J."
  - family-names: "Zhang"
    given-names: "Net"
`;
  const profiles = { egrace479: 'Elizabeth Campolongo', thompsonmj: 'Matt Thompson', beanbean9339: 'Isabella Lo' };
  const baseFetch = createImporterFetch({
    filteredCommits: [
      {
        commit: {
          author: { name: 'Elizabeth Campolongo', date: '2025-12-01T00:00:00Z' },
          committer: { date: '2025-12-01T00:00:00Z' },
          message: 'Edit guide\n\nCo-authored-by: Matt Thompson <thompsonmj@users.noreply.github.com>',
        },
        author: { login: 'egrace479', type: 'User' },
      },
      {
        commit: {
          author: { name: 'Isabella Lo', date: '2025-12-02T00:00:00Z' },
          committer: { date: '2025-12-02T00:00:00Z' },
          message: 'Add page',
        },
        author: { login: 'beanbean9339', type: 'User' },
      },
    ],
    contributors: [
      { login: 'egrace479', type: 'User', contributions: 132 },
      { login: 'thompsonmj', type: 'User', contributions: 17 },
      { login: 'beanbean9339', type: 'User', contributions: 14 },
    ],
  });
  globalThis.fetch = async (url) => {
    const value = String(url);
    if (value.endsWith('/branches/main')) return jsonResponse({ name: 'main' });
    if (value.includes('/git/trees/main?')) return jsonResponse({ tree: [{ path: 'CITATION.cff' }] });
    if (value.endsWith('/contents/CITATION.cff?ref=main')) {
      return jsonResponse({ encoding: 'base64', content: Buffer.from(citation).toString('base64') });
    }
    const profileMatch = value.match(/\/users\/([^/?]+)$/);
    if (profileMatch && profiles[profileMatch[1]]) {
      return jsonResponse({ login: profileMatch[1], type: 'User', name: profiles[profileMatch[1]] });
    }
    return baseFetch(url);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo', {
      contributorSince: '2025-11-16',
      lookupExternalDoi: false,
    });

    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.metadata.authors.map((author) => `${author.givenNames} ${author.familyNames}`), [
      'Elizabeth G. Campolongo', 'Matthew J. Thompson', 'Net Zhang',
    ]);
    assert.equal(result.authorCandidates.some((candidate) => candidate.autoSelected), false);

    const notCredited = result.warnings.find((warning) => warning.code === 'contributors-not-auto-credited');
    assert.ok(notCredited);
    assert.match(notCredited.message, /^Review GitHub author candidates; 1 GitHub contributor\(s\) are not listed in repository metadata files: Isabella Lo\.$/);

    // Matt Thompson is active in the range through a Co-authored-by trailer, so only Net Zhang is outside it.
    const outsideRange = result.warnings.find((warning) => warning.code === 'metadata-authors-outside-range');
    assert.ok(outsideRange);
    assert.match(outsideRange.message, /^1 metadata author\(s\) remain credited but had no scanned commits since 2025-11-16: Net Zhang\.$/);

    const withoutBounds = await importGithubMetadata('https://github.com/test-owner/test-repo', { lookupExternalDoi: false });
    assert.equal(withoutBounds.warnings.some((warning) => warning.code === 'metadata-authors-outside-range'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata keeps authors empty when the automatic credit limit is zero', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = createImporterFetch({
    initialCommits: [],
    contributors: [{ login: 'alice', type: 'User', contributions: 20 }],
  });

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo', {
      inspectRepositoryFiles: false,
      lookupExternalDoi: false,
      contributorFallbackLimit: 0,
    });

    assert.equal(result.errors.length, 0);
    assert.deepEqual(result.metadata.authors, []);
    assert.equal(result.authorCandidates.some((candidate) => candidate.givenNames === 'Alice' && candidate.autoSelected), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata keeps authors empty when the cutoff excludes every contributor', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = createImporterFetch({
    initialCommits: [],
    filteredCommits: [],
    contributors: [{ login: 'alice', type: 'User', contributions: 20 }],
  });

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo', {
      inspectRepositoryFiles: false,
      lookupExternalDoi: false,
      contributorFallbackLimit: 5,
      contributorSince: '2025-01-01',
    });

    assert.equal(result.errors.length, 0);
    assert.deepEqual(result.metadata.authors, []);
    assert.equal(result.authorCandidates.some((candidate) => candidate.givenNames === 'Alice' && candidate.autoSelected), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata uses co-authors only from the date-filtered commit scan', async () => {
  const originalFetch = globalThis.fetch;
  const coAuthorCommit = (name) => ({
    commit: {
      author: { name: 'Commit Author', date: '2020-06-01T00:00:00Z' },
      committer: { date: '2020-06-01T00:00:00Z' },
      message: `Feature work\n\nCo-authored-by: ${name} <person@example.org>`,
    },
  });
  globalThis.fetch = createImporterFetch({
    initialCommits: [coAuthorCommit('After Cutoff')],
    filteredCommits: [coAuthorCommit('Within Cutoff')],
    contributors: [],
  });

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo', {
      inspectRepositoryFiles: false,
      lookupExternalDoi: false,
      contributorFallbackLimit: 5,
      contributorSince: '2020-01-01',
      contributorUntil: '2020-12-31',
    });

    assert.equal(result.errors.length, 0);
    assert.deepEqual(result.metadata.authors, []);
    assert.equal(result.authorCandidates.some((author) => `${author.givenNames} ${author.familyNames}` === 'Within Cutoff'), true);
    assert.equal(result.authorCandidates.some((author) => `${author.givenNames} ${author.familyNames}` === 'After Cutoff'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata deduplicates likely name variants between citation and contributors', async () => {
  const originalFetch = globalThis.fetch;

  const citationText = `cff-version: 1.2.0\ntitle: "OpenCite"\nversion: "1.0.0"\ndate-released: "2025-01-02"\nrepository-code: "https://github.com/test-owner/test-repo"\nauthors:\n  - family-names: "Doe"\n    given-names: "Jane"\n`;
  const citationBase64 = Buffer.from(citationText, 'utf8').toString('base64');

  globalThis.fetch = async (url) => {
    const value = String(url);

    if (value.endsWith('/repos/test-owner/test-repo')) {
      return Response.json({
        name: 'test-repo',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        license: { spdx_id: 'MIT' },
        created_at: '2025-01-01T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/releases/latest')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.endsWith('/repos/test-owner/test-repo/commits?per_page=1&sha=main')) {
      return Response.json([{ commit: { committer: { date: '2025-01-02T00:00:00Z' } } }]);
    }

    if (value.endsWith('/repos/test-owner/test-repo/branches/main')) {
      return Response.json({ name: 'main' });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/CITATION.cff?ref=main')) {
      return Response.json({ encoding: 'base64', content: citationBase64 });
    }

    if (value.includes('/repos/test-owner/test-repo/contents/')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    if (value.includes('/repos/test-owner/test-repo/contributors?')) {
      return Response.json([{ login: 'janedoe', type: 'User' }]);
    }

    if (value.endsWith('/users/janedoe')) {
      return Response.json({
        login: 'janedoe',
        type: 'User',
        name: 'Jane A Doe',
        company: 'Imageomics',
        html_url: 'https://github.com/janedoe',
      });
    }

    if (value.endsWith('/users/janedoe/social_accounts')) {
      return Response.json([]);
    }

    if (value === 'https://github.com/janedoe') {
      return new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    }

    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo', {
      contributorFallbackLimit: 5,
    });

    assert.equal(result.errors.length, 0);
    assert.equal(result.metadata.authors.length, 1);
    assert.equal(result.metadata.authors[0].familyNames, 'Doe');
    assert.equal(result.metadata.authors[0].givenNames.startsWith('Jane'), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata resolves the commit hash for a release tag matching the version', async () => {
  const originalFetch = globalThis.fetch;
  const sha = '0123456789abcdef0123456789abcdef01234567';

  globalThis.fetch = async (url) => {
    const value = String(url);

    if (value.endsWith('/repos/test-owner/test-repo')) {
      return Response.json({
        name: 'test-repo',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        license: { spdx_id: 'MIT' },
        created_at: '2025-01-01T00:00:00Z',
      });
    }

    if (value.endsWith('/repos/test-owner/test-repo/releases?per_page=1')) {
      return Response.json([{ tag_name: 'v1.2.3', published_at: '2025-02-01T00:00:00Z' }]);
    }

    if (value.endsWith('/repos/test-owner/test-repo/commits/v1.2.3')) {
      return Response.json({ sha });
    }

    if (value.includes('/repos/test-owner/test-repo/commits?')) {
      return Response.json([{ commit: { committer: { date: '2025-01-02T00:00:00Z' } } }]);
    }

    if (value.includes('/repos/test-owner/test-repo/contributors?')) {
      return Response.json([]);
    }

    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const result = await importGithubMetadata('https://github.com/test-owner/test-repo', { lookupExternalDoi: false });

    assert.equal(result.metadata.version, 'v1.2.3');
    assert.equal(result.metadata.releaseTag, 'v1.2.3');
    assert.equal(result.metadata.releaseCommit, sha);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('importGithubMetadata resolves only release tags matching the citation version', async () => {
  const originalFetch = globalThis.fetch;
  const sha = '0123456789abcdef0123456789abcdef01234567';
  let version = '1.2.3';
  const requestedUrls = [];

  globalThis.fetch = async (url) => {
    const value = String(url);
    requestedUrls.push(value);
    if (value.endsWith('/repos/test-owner/test-repo')) {
      return Response.json({
        name: 'test-repo',
        html_url: 'https://github.com/test-owner/test-repo',
        default_branch: 'main',
        topics: [],
        license: { spdx_id: 'MIT' },
        created_at: '2025-01-01T00:00:00Z',
      });
    }
    if (value.endsWith('/repos/test-owner/test-repo/releases?per_page=1')) {
      return Response.json([{ tag_name: 'v1.2.3', published_at: '2025-02-01T00:00:00Z' }]);
    }
    if (value.endsWith('/repos/test-owner/test-repo/commits/v1.2.3')) {
      return Response.json({ sha });
    }
    if (value.includes('/repos/test-owner/test-repo/commits?')) {
      return Response.json([{ commit: { committer: { date: '2025-01-02T00:00:00Z' } } }]);
    }
    if (value.includes('/repos/test-owner/test-repo/contents/CITATION.cff?ref=main')) {
      const citation = `cff-version: 1.2.0\ntitle: "OpenCite"\nversion: "${version}"\ndate-released: "2025-01-02"\nrepository-code: "https://github.com/test-owner/test-repo"\nauthors:\n  - family-names: "Doe"\n    given-names: "Jane"\n`;
      return Response.json({ encoding: 'base64', content: Buffer.from(citation).toString('base64') });
    }
    if (value.includes('/repos/test-owner/test-repo/contents/')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    }
    if (value.includes('/repos/test-owner/test-repo/contributors?')) {
      return Response.json([]);
    }
    throw new Error(`Unexpected fetch URL: ${value}`);
  };

  try {
    const options = { lookupExternalDoi: false };
    const matching = await importGithubMetadata('https://github.com/test-owner/test-repo', options);
    assert.deepEqual(matching.errors, []);
    assert.equal(matching.metadata.version, '1.2.3');
    assert.equal(matching.metadata.releaseTag, 'v1.2.3');
    assert.equal(matching.metadata.releaseCommit, sha);
    assert.equal(requestedUrls.filter((url) => url.endsWith('/commits/v1.2.3')).length, 1);

    version = '2.0.0';
    requestedUrls.length = 0;
    const mismatched = await importGithubMetadata('https://github.com/test-owner/test-repo', options);
    assert.deepEqual(mismatched.errors, []);
    assert.equal(mismatched.metadata.version, '2.0.0');
    assert.equal(mismatched.metadata.releaseTag, '');
    assert.equal(mismatched.metadata.releaseCommit, '');
    assert.equal(requestedUrls.some((url) => url.endsWith('/commits/v1.2.3')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
