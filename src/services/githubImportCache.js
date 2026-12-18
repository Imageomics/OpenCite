import { parseGithubUrl, resolveGithubToken } from './githubApi.js';
import { importGithubMetadata } from './githubImporter.js';

const CACHE_PREFIX = 'opencite.github-import.v1:';
const FRESH_MS = 10 * 60 * 1000;
const MAX_AGE_MS = 60 * 60 * 1000;

function warning(code, message) {
  return { kind: 'warning', source: 'github-cache', code, message };
}

async function cacheKey({ owner, repo }, authToken, options) {
  const { authToken: ignoredToken, ...importSettings } = options;
  let identity = 'anonymous';
  if (authToken) {
    if (!globalThis.crypto?.subtle) {
      throw new Error('Secure token fingerprinting is unavailable.');
    }
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(authToken));
    identity = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  return `${CACHE_PREFIX}${identity}:${encodeURIComponent(owner.toLowerCase())}/${encodeURIComponent(repo.toLowerCase())}:${JSON.stringify(importSettings)}`;
}

function withWarning(result, item) {
  return { ...result, warnings: [...result.warnings, item] };
}

export async function importCachedGithubMetadata(repoUrl, options = {}, {
  forceRefresh = false,
  confirmStale = () => false,
  importer = importGithubMetadata,
  now = Date.now(),
} = {}) {
  let storage;
  let key;
  let cached;
  let cacheWarning;
  try {
    storage = globalThis.sessionStorage;
    if (!storage) throw new Error('Session storage is unavailable.');
  } catch (error) {
    cacheWarning = warning(
      'github-cache-unavailable',
      `GitHub import caching is unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
    storage = null;
  }

  if (storage) {
    let repository;
    try {
      repository = parseGithubUrl(repoUrl);
    } catch {
      storage = null;
    }

    if (storage && repository) {
      try {
        key = await cacheKey(repository, resolveGithubToken(options), options);
      } catch (error) {
        storage = null;
        if (!(error instanceof Error && error.message === 'Secure token fingerprinting is unavailable.')) {
          cacheWarning = warning(
            'github-cache-unavailable',
            `GitHub import caching is unavailable: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
  }

  if (storage && key) {
    try {
      const stored = storage.getItem(key);
      if (stored) {
        let entry;
        try {
          entry = JSON.parse(stored);
        } catch {
          entry = null;
        }
        if (!Number.isFinite(entry?.timestamp)
          || !entry?.result?.metadata
          || !Array.isArray(entry.result.warnings)
          || !Array.isArray(entry.result.errors)
          || entry.result.errors.length > 0) {
          storage.removeItem(key);
        } else {
          const age = now - entry.timestamp;
          if (age >= 0 && age <= MAX_AGE_MS) {
            cached = entry;
          } else {
            storage.removeItem(key);
          }
        }
      }
    } catch (error) {
      cacheWarning = warning(
        'github-cache-unavailable',
        `GitHub import caching is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
      storage = null;
    }
  }

  if (cached && !forceRefresh && now - cached.timestamp <= FRESH_MS) {
    return withWarning(cached.result, warning(
      'github-cache-used',
      `Using GitHub metadata cached at ${new Date(cached.timestamp).toLocaleString()}. Use Refresh from GitHub to check for changes.`,
    ));
  }

  let result = await importer(repoUrl, options);
  const rateLimited = [...result.errors, ...result.warnings].some((item) => item.code === 'rate-limited');
  if (rateLimited && cached && await confirmStale(cached.timestamp)) {
    result = withWarning(cached.result, warning(
      'github-cache-rate-limited',
      `GitHub rate-limited the request; using cached metadata from ${new Date(cached.timestamp).toLocaleString()}. Review it for changes.`,
    ));
  } else if (storage && key && result.errors.length === 0 && !result.warnings.some((item) => (
    [
      'rate-limited',
      'request-failed',
      'parse-failed',
      // 'contributor-names-unavailable' is intentionally absent: failed profile
      // fetches already raise 'rate-limited'/'request-failed', and a contributor
      // with no GitHub display name will not change on retry.
      'citation-file-invalid',
      'citation-file-skipped',
      'zenodo-file-invalid',
      'zenodo-file-skipped',
    ].includes(item.code)
  ))) {
    try {
      storage.setItem(key, JSON.stringify({ timestamp: now, result }));
    } catch (error) {
      cacheWarning = warning(
        'github-cache-unavailable',
        `Could not save this GitHub import in the session cache: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return cacheWarning ? withWarning(result, cacheWarning) : result;
}
