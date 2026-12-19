import {
  buildGithubContributorsApiUrl,
  buildGithubRequestConfig,
  buildGithubUserApiUrl,
  buildGithubUserSocialAccountsApiUrl,
} from './githubApi.js';
import { dedupeAuthors } from './githubImporterAuthors.js';

const DEFAULT_CONTRIBUTOR_FALLBACK_LIMIT = 50;
const MAX_CONTRIBUTOR_FALLBACK_LIMIT = 50;
const CONTRIBUTOR_CANDIDATE_EXAMINATION_OVERHEAD = 20;
const MAX_CONTRIBUTOR_CANDIDATE_EXAMINATION = 70;
const UNAUTHENTICATED_CONTRIBUTOR_CANDIDATE_EXAMINATION_LIMIT = 25;
const UNAUTHENTICATED_CONTRIBUTOR_PAGE_LIMIT = 2;
const AUTHENTICATED_CONTRIBUTOR_PAGE_LIMIT = 10;
const GITHUB_PAGE_SIZE = 100;

export function isAutomatedContributorIdentity(value, cleanString) {
  const text = cleanString(value ?? '').trim();
  if (!text) {
    return false;
  }

  const normalized = text.toLowerCase().replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return false;
  }

  if (normalized.includes('copilot') || normalized.includes('gemini') || normalized.includes('chatgpt') || normalized.includes('openai') || normalized.includes('cursor')) {
    return true;
  }

  if (normalized.includes('[bot]') || normalized.endsWith('-bot') || normalized.startsWith('bot-') || normalized.includes('-bot')) {
    return true;
  }

  // 'claude' is intentionally excluded here: it's a real human first name, so a bare
  // single-token identity of "claude" should not be treated as the AI assistant.
  // Actual Claude-related bot accounts still match via the multi-token phrase checks below.
  const singleTokenAutomation = new Set([
    'copilot',
    'codex',
    'dependabot',
    'chatgpt',
    'gpt',
    'openai',
    'gemini',
    'cursor',
    'assistant',
    'bot',
  ]);

  const tokens = normalized.split(/\s+/).filter(Boolean);
  if (tokens.length === 1) {
    return singleTokenAutomation.has(tokens[0]);
  }

  const [first, second] = tokens;
  const secondTokenIsAutomationKeyword = Boolean(second) && [
    'actions',
    'copilot',
    'agent',
    'code',
    'cli',
    'bot',
    'assistant',
  ].includes(second);

  if (first === 'github' && secondTokenIsAutomationKeyword) {
    return true;
  }

  if ((first === 'claude' || first === 'copilot' || first === 'gemini' || first === 'cursor' || first === 'swe') && secondTokenIsAutomationKeyword) {
    return true;
  }

  if (first === 'claude' && second === 'fable') {
    return true;
  }

  const combinedPhrase = normalized.replace(/-/g, ' ');
  return [
    'github actions',
    'github copilot',
    'copilot agent',
    'swe agent',
    'claude code',
    'claude agent',
    'claude bot',
    'claude cli',
    'codex',
    'dependabot',
    'chatgpt',
    'openai',
    'gemini code',
    'gemini agent',
    'gemini cli',
    'cursor agent',
    'cursor cli',
    'ai assistant',
  ].some((phrase) => combinedPhrase.includes(phrase));
}

function isAutomatedContributor(contributor, profile, cleanString) {
  const login = cleanString(profile?.login ?? contributor?.login ?? '').toLowerCase();
  const contributorType = cleanString(contributor?.type ?? '').toLowerCase();
  const profileType = cleanString(profile?.type ?? '').toLowerCase();
  const profileName = cleanString(profile?.name ?? '').toLowerCase();

  if ((contributorType && contributorType !== 'user') || (profileType && profileType !== 'user')) {
    return true;
  }

  if (isAutomatedContributorIdentity(login, cleanString)) {
    return true;
  }

  if (isAutomatedContributorIdentity(profileName, cleanString)) {
    return true;
  }

  return false;
}

async function fetchAllContributors(owner, repo, warnings, authToken, maxContributors, { fetchOptionalJson, addWarning }) {
  const contributors = [];
  let page = 1;
  const maxPages = authToken ? AUTHENTICATED_CONTRIBUTOR_PAGE_LIMIT : UNAUTHENTICATED_CONTRIBUTOR_PAGE_LIMIT;
  const sortByContributionCount = (left, right) => {
    const leftCount = Number(left?.contributions);
    const rightCount = Number(right?.contributions);
    if (Number.isFinite(leftCount) && Number.isFinite(rightCount) && leftCount !== rightCount) {
      return rightCount - leftCount;
    }
    return 0;
  };

  while (true) {
    const pageContributors = await fetchOptionalJson(
      buildGithubContributorsApiUrl(owner, repo, page, GITHUB_PAGE_SIZE),
      buildGithubRequestConfig({
        authToken,
        source: 'contributors',
        label: `contributors page ${page}`,
        onWarning: (source, code, message, details = {}) => addWarning(warnings, source, code, message, details),
      }),
    ) || [];

    if (!Array.isArray(pageContributors) || pageContributors.length === 0) {
      break;
    }

    const eligiblePageContributors = pageContributors.filter((contributor) => !isAutomatedContributor(contributor, null, (value) => String(value ?? '')));
    const excludedAutomatedCount = pageContributors.length - eligiblePageContributors.length;
    if (excludedAutomatedCount > 0) {
      addWarning(warnings, 'authors', 'automated-contributors-excluded',
        `Excluded ${excludedAutomatedCount} automated account(s) from fallback authors.`, { owner, repo });
    }
    contributors.push(...eligiblePageContributors);

    if (contributors.length >= maxContributors) {
      if (contributors.length > maxContributors || pageContributors.length === GITHUB_PAGE_SIZE) {
        addWarning(warnings, 'authors', 'contributor-profiles-limited',
          `Looked up at most ${maxContributors} contributor profiles; additional contributors may be missing.`, { owner, repo });
      }
      return contributors.sort(sortByContributionCount).slice(0, maxContributors);
    }

    if (pageContributors.length < GITHUB_PAGE_SIZE) {
      break;
    }

    if (page >= maxPages) {
      addWarning(warnings, 'authors', 'contributor-scan-limited',
        `Scanned the first ${page * GITHUB_PAGE_SIZE} contributor entries; stopped after ${page} pages to limit API requests.`,
        { owner, repo, scannedPages: page, scannedContributors: page * GITHUB_PAGE_SIZE });
      break;
    }

    page += 1;
  }

  return contributors.sort(sortByContributionCount);
}

export function resolveContributorFallbackLimit(options = {}) {
  const rawLimit = options?.contributorFallbackLimit;
  if (rawLimit === undefined || rawLimit === null || rawLimit === '') {
    return DEFAULT_CONTRIBUTOR_FALLBACK_LIMIT;
  }
  const limit = Number(rawLimit);
  return Number.isFinite(limit)
    ? Math.min(MAX_CONTRIBUTOR_FALLBACK_LIMIT, Math.max(0, Math.trunc(limit)))
    : DEFAULT_CONTRIBUTOR_FALLBACK_LIMIT;
}

// Accepts a YYYY-MM-DD date (or a full ISO timestamp) and returns an ISO string, or '' if unusable.
// A plain end date is inclusive, so it resolves to the end of that day.
function resolveContributorDate(value, endOfDay = false) {
  const text = String(value ?? '').trim();
  if (!text) {
    return '';
  }

  const isPlainDate = /^\d{4}-\d{2}-\d{2}$/.test(text);
  const date = isPlainDate ? new Date(`${text}T${endOfDay ? '23:59:59.999' : '00:00:00'}Z`) : new Date(text);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  if (isPlainDate && date.toISOString().slice(0, 10) !== text) {
    return '';
  }
  return date.toISOString().replace('.000Z', 'Z');
}

export function resolveContributorSince(value) {
  return resolveContributorDate(value);
}

export function resolveContributorUntil(value) {
  return resolveContributorDate(value, true);
}

export function extractCoAuthorNamesFromCommitMessage(message) {
  const names = new Set();
  const text = String(message ?? '');

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || !/^[Cc]o-authored-by:/i.test(trimmed)) {
      continue;
    }

    const rawName = trimmed
      .replace(/^[Cc]o-authored-by:\s*/i, '')
      .replace(/\s*<[^>]+>\s*$/, '')
      .trim();

    if (!rawName || /\d/.test(rawName) || isAutomatedContributorIdentity(rawName, (value) => String(value ?? ''))) {
      continue;
    }

    names.add(rawName);
  }

  return [...names];
}

export async function fetchContributorAuthors({
  owner,
  repo,
  warnings,
  authToken = '',
  contributorFallbackLimit = DEFAULT_CONTRIBUTOR_FALLBACK_LIMIT,
  emitFallbackWarning = true,
  cleanString,
  normalizeAuthor,
  normalizeAuthors,
  addWarning,
  fetchOptionalJson,
  extractOrcidFromGithubProfile,
}) {
  const safeContributorFallbackLimit = resolveContributorFallbackLimit({ contributorFallbackLimit });
  const candidateExaminationCeiling = authToken
    ? MAX_CONTRIBUTOR_CANDIDATE_EXAMINATION
    : UNAUTHENTICATED_CONTRIBUTOR_CANDIDATE_EXAMINATION_LIMIT;
  const candidateExaminationLimit = safeContributorFallbackLimit === 0
    ? 0
    : Math.min(candidateExaminationCeiling, safeContributorFallbackLimit + CONTRIBUTOR_CANDIDATE_EXAMINATION_OVERHEAD);
  if (candidateExaminationLimit === 0) {
    return { fallbackAuthors: [], lookupAuthors: [], candidates: [] };
  }
  const contributors = await fetchAllContributors(owner, repo, warnings, authToken, candidateExaminationLimit, {
    fetchOptionalJson,
    addWarning,
  });

  if (!Array.isArray(contributors) || contributors.length === 0) {
    return {
      fallbackAuthors: [],
      lookupAuthors: [],
      candidates: [],
    };
  }

  if (emitFallbackWarning) {
    addWarning(
      warnings,
      'authors',
      'commit-based-fallback',
      safeContributorFallbackLimit
        ? `Using top ${safeContributorFallbackLimit} contributors as fallback authors.`
        : 'Using contributors as fallback authors.',
      { owner, repo },
    );
  }

  const profiles = await Promise.all(
    contributors.map(async (contributor) => {
      const login = cleanString(contributor?.login ?? '');
      if (!login) {
        return {
          contributor,
          profile: null,
          socialAccounts: [],
          author: null,
          autoFilledOrcid: false,
          excludedAutomated: false,
        };
      }

      if (isAutomatedContributor(contributor, null, cleanString)) {
        return {
          contributor,
          profile: null,
          socialAccounts: [],
          author: null,
          autoFilledOrcid: false,
          excludedAutomated: true,
        };
      }

      const profile = await fetchOptionalJson(
        buildGithubUserApiUrl(login),
        buildGithubRequestConfig({
          authToken,
          source: 'contributor-profile',
          label: `the profile for ${login}`,
          onWarning: (source, code, message, details = {}) => addWarning(warnings, source, code, message, details),
        }),
      );

      if (!profile) {
        return {
          contributor,
          profile: null,
          socialAccounts: [],
          author: null,
          autoFilledOrcid: false,
          excludedAutomated: false,
        };
      }

      const socialAccounts = authToken
        ? await fetchOptionalJson(
          buildGithubUserSocialAccountsApiUrl(login),
          buildGithubRequestConfig({
            authToken,
            source: 'contributor-profile-links',
            label: `the profile links for ${login}`,
            onWarning: (source, code, message, details = {}) => addWarning(warnings, source, code, message, details),
          }),
        ) || []
        : [];

      if (isAutomatedContributor(contributor, profile, cleanString)) {
        return {
          contributor,
          profile,
          socialAccounts,
          author: null,
          autoFilledOrcid: false,
          excludedAutomated: true,
        };
      }

      const profileOrcid = extractOrcidFromGithubProfile(profile, socialAccounts);
      const hasDisplayName = profile?.name && cleanString(profile.name).toLowerCase() !== login.toLowerCase();

      if (hasDisplayName || profileOrcid) {
        return {
          contributor,
          profile,
          socialAccounts,
          author: normalizeAuthor({
            name: hasDisplayName ? profile.name : '',
            affiliation: profile.company ?? '',
            orcid: profileOrcid,
          }),
          autoFilledOrcid: Boolean(profileOrcid),
          excludedAutomated: false,
        };
      }

      return {
        contributor,
        profile,
        socialAccounts,
        author: null,
        autoFilledOrcid: false,
        excludedAutomated: false,
      };
    }),
  );

  const excludedAutomatedCount = profiles.filter((entry) => entry?.excludedAutomated).length;
  if (excludedAutomatedCount > 0) {
    addWarning(
      warnings,
      'authors',
      'automated-contributors-excluded',
      `Excluded ${excludedAutomatedCount} automated account(s) from fallback authors.`,
      { owner, repo },
    );
  }

  const unresolvedNameCount = profiles.filter((entry) => (
    entry?.contributor?.login
    && !(entry.profile?.name && cleanString(entry.profile.name).toLowerCase() !== cleanString(entry.contributor.login).toLowerCase())
    && !entry.excludedAutomated
  )).length;
  if (unresolvedNameCount > 0) {
    addWarning(
      warnings,
      'authors',
      'contributor-names-unavailable',
      `Could not determine names for ${unresolvedNameCount} GitHub contributor(s); review the author list and retry with a GitHub token if needed.`,
      { owner, repo },
    );
  }

  const autoFilledOrcidCount = profiles.filter((entry) => entry?.autoFilledOrcid).length;
  if (autoFilledOrcidCount > 0) {
    addWarning(
      warnings,
      'authors',
      'orcid-autofilled',
      `Auto-filled ORCID for ${autoFilledOrcidCount} contributor(s) from GitHub profile data.`,
      { owner, repo },
    );
  }

  const fallbackAuthors = profiles
    .filter((entry) => !entry?.excludedAutomated)
    .map((entry) => entry?.author)
    .filter(Boolean)
    .slice(0, safeContributorFallbackLimit);
  const lookupAuthors = profiles.map((entry) => entry?.author);

  return {
    fallbackAuthors: dedupeAuthors(normalizeAuthors(fallbackAuthors)),
    lookupAuthors: dedupeAuthors(normalizeAuthors(lookupAuthors)),
    githubLogins: contributors.map((contributor) => cleanString(contributor?.login ?? '').toLowerCase()).filter(Boolean),
    candidates: profiles
      .filter((entry) => !entry?.excludedAutomated && entry?.contributor?.login)
      .map((entry) => ({
        author: entry.author,
        login: cleanString(entry.contributor?.login ?? ''),
        contributions: Number(entry.contributor?.contributions) || 0,
      })),
  };
}
