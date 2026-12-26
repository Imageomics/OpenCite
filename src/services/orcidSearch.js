import { givenNamesHavePrefix } from '../utils/authors.js';
import { isValidOrcidFormat, normalizeOrcid, stripOrcidUrl } from '../utils/orcid.js';

const ORCID_SEARCH_ROW_LIMIT = 100;

function quoteQueryValue(value) {
  return `"${String(value ?? '').replace(/"/g, '\\"').trim()}"`;
}

// Affiliation is intentionally not part of the query: GitHub "Company" values
// (e.g. "@Imageomics, @ABC") rarely match ORCID org names, and requiring a
// match hides valid results. It is only used to rank and disambiguate.
function buildOrcidQueryForAuthor({ givenNames, familyNames }, allowPrefix) {
  const parts = [];
  const given = String(givenNames ?? '').trim().split(/\s+/)[0];
  const family = String(familyNames ?? '').trim();

  if (given) {
    const searchablePrefix = allowPrefix && /^[A-Za-z]{3,5}$/.test(given);
    parts.push(`given-names:${searchablePrefix ? `${given}*` : quoteQueryValue(given)}`);
  }

  if (family) {
    parts.push(`family-name:${quoteQueryValue(family)}`);
  }

  const primaryQuery = parts.join(' AND ');
  if (!given || !family) {
    return primaryQuery;
  }
  return `(${primaryQuery}) OR (other-names:${quoteQueryValue(given)} AND other-names:${quoteQueryValue(family)})`;
}

export function buildOrcidQuery(author) {
  return buildOrcidQueryForAuthor(author, true);
}

function normalizeCandidate(result) {
  const orcidId = String(result?.['orcid-id'] ?? '').trim();
  if (!orcidId) {
    return null;
  }

  const givenNames = String(result?.['given-names'] ?? '').trim();
  const familyNames = String(result?.['family-names'] ?? '').trim();
  const rawOtherNames = result?.['other-name'];
  const otherNames = (Array.isArray(rawOtherNames) ? rawOtherNames : [rawOtherNames])
    .map((name) => String(name ?? '').trim())
    .filter(Boolean);
  const affiliations = [];

  for (const key of ['institution-name', 'employment-org-name', 'ror-org-name']) {
    const rawValue = result?.[key];
    if (Array.isArray(rawValue)) {
      affiliations.push(...rawValue.map((item) => String(item ?? '').trim()).filter(Boolean));
    } else if (rawValue) {
      affiliations.push(String(rawValue).trim());
    }
  }

  return {
    orcid: `https://orcid.org/${orcidId}`,
    givenNames,
    familyNames,
    otherNames,
    affiliations,
    affiliation: affiliations[0] ?? '',
    label: [givenNames, familyNames].filter(Boolean).join(' ').trim() || otherNames[0] || orcidId,
  };
}

function normalizeName(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitAffiliations(value) {
  const affiliations = [];
  const groups = String(value ?? '').split(/[;|]/);
  const institutionPattern = /\b(university|college|institute|center|centre|school|laboratory|lab)\b/i;

  for (const group of groups) {
    const parts = group.split(',');
    let current = parts[0] ?? '';
    let hasCampusSuffix = false;

    for (const part of parts.slice(1)) {
      const next = part.trim();
      const currentIsUniversityOf = /\b(?:university|college)\s+of\b/i.test(current);
      const nextHasInstitutionName = institutionPattern.test(next);

      if (
        current.trim().startsWith('@')
        || next.startsWith('@')
        || !institutionPattern.test(current)
        || nextHasInstitutionName
        || hasCampusSuffix
        || !currentIsUniversityOf
      ) {
        affiliations.push(current);
        current = part;
        hasCampusSuffix = false;
      } else {
        current += `,${part}`;
        hasCampusSuffix = true;
      }
    }

    affiliations.push(current);
  }

  return affiliations.map((part) => part.trim()).filter(Boolean);
}

const genericAffiliationWords = new Set([
  'association',
  'center',
  'centre',
  'college',
  'department',
  'institute',
  'laboratory',
  'lab',
  'organization',
  'organisation',
  'school',
  'university',
]);

function affiliationNamesMatch(company, institution, allowTokenMatch) {
  if (!company || !institution) {
    return false;
  }

  if (company === institution) {
    return true;
  }

  const shorter = company.length < institution.length ? company : institution;
  const longer = company.length < institution.length ? institution : company;
  const shorterWords = shorter.split(' ');
  const longerWords = longer.split(' ');

  if (shorterWords.length === 1) {
    if (!allowTokenMatch) {
      return false;
    }

    if (shorterWords[0].length >= 5 && !genericAffiliationWords.has(shorterWords[0])) {
      return longerWords.includes(shorterWords[0]);
    }
  }

  const startsWithShorter = longer.startsWith(`${shorter} `);
  const endsWithShorter = longer.endsWith(` ${shorter}`);
  const extraWords = startsWithShorter
    ? longerWords.slice(shorterWords.length)
    : longerWords.slice(0, longerWords.length - shorterWords.length);

  return (startsWithShorter || endsWithShorter)
    && extraWords.length > 0
    && extraWords.every((word) => genericAffiliationWords.has(word));
}

export function affiliationLooksSimilar(companyValues, institution) {
  const companies = splitAffiliations(companyValues);
  const normalizedInstitution = normalizeName(institution).replace(/^the\s+/, '');
  if (!normalizedInstitution) {
    return false;
  }

  return companies.some((company) => {
    const normalizedCompany = normalizeName(company).replace(/^the\s+/, '');
    if (!normalizedCompany) {
      return false;
    }
    const isExplicitCompanyHandle = company.trim().startsWith('@');
    const allowTokenMatch = !String(companyValues ?? '').includes(',') || isExplicitCompanyHandle;
    return affiliationNamesMatch(normalizedCompany, normalizedInstitution, allowTokenMatch);
  });
}

function getCandidateAffiliations(candidate) {
  if (Array.isArray(candidate?.affiliations) && candidate.affiliations.length > 0) {
    return candidate.affiliations;
  }

  return candidate?.affiliation ? [candidate.affiliation] : [];
}

// Candidate shares the first given name and family name (directly or via a
// public other name), e.g. "Sam Lee" vs "Sam J. Lee".
function firstGivenAndFamilyMatch(given, family, candidate) {
  const sameFirstGiven = normalizeName(candidate.givenNames).split(' ')[0] === given
    && normalizeName(candidate.familyNames) === family;
  return sameFirstGiven || (candidate.otherNames ?? []).some((name) => {
    const normalized = normalizeName(name);
    return normalized.startsWith(`${given} `) && normalized.endsWith(` ${family}`);
  });
}

function namesMayMatch(author, candidate) {
  const given = normalizeName(author?.givenNames).split(' ')[0];
  const family = normalizeName(author?.familyNames);
  if (!given || !family) return false;

  const prefixMatches = normalizeName(candidate.familyNames) === family
    && givenNamesHavePrefix(author.givenNames, candidate.givenNames);
  return firstGivenAndFamilyMatch(given, family, candidate) || prefixMatches;
}

function rankCandidates(candidates, author) {
  const given = normalizeName(author?.givenNames);
  const family = normalizeName(author?.familyNames);
  const affiliation = String(author?.affiliation ?? '').trim();

  return candidates
    .map((candidate, index) => {
      const exactNameMatch = normalizeName(candidate.givenNames) === given
        && normalizeName(candidate.familyNames) === family;
      const possibleNameMatch = namesMayMatch(author, candidate);
      const affiliationMatch = Boolean(affiliation) && getCandidateAffiliations(candidate)
        .some((candidateAffiliation) => affiliationLooksSimilar(affiliation, candidateAffiliation));
      const exactOtherName = (candidate.otherNames ?? []).some((name) => normalizeName(name) === `${given} ${family}`);
      const prefixMatch = normalizeName(candidate.familyNames) === family
        && givenNamesHavePrefix(author.givenNames, candidate.givenNames);
      const strongNameMatch = exactNameMatch || exactOtherName || (prefixMatch && affiliationMatch);
      return { candidate, index, strongNameMatch, possibleNameMatch, affiliationMatch, exactNameMatch };
    })
    .sort((left, right) => {
      if (left.strongNameMatch !== right.strongNameMatch) {
        return left.strongNameMatch ? -1 : 1;
      }
      if (left.possibleNameMatch !== right.possibleNameMatch) {
        return left.possibleNameMatch ? -1 : 1;
      }
      if (left.affiliationMatch !== right.affiliationMatch) {
        return left.affiliationMatch ? -1 : 1;
      }
      if (left.exactNameMatch !== right.exactNameMatch) {
        return left.exactNameMatch ? -1 : 1;
      }
      return left.index - right.index;
    })
    .map(({ candidate }) => candidate);
}

export function pickPreferredOrcidCandidate(author, candidates) {
  const given = normalizeName(author?.givenNames);
  const firstGiven = given.split(' ')[0];
  const family = normalizeName(author?.familyNames);
  const affiliation = String(author?.affiliation ?? '').trim();
  const exactNameMatches = candidates.filter((candidate) => {
    return normalizeName(candidate.givenNames) === given && normalizeName(candidate.familyNames) === family;
  });

  const ambiguousNameMatches = candidates.some((candidate) => (
    !exactNameMatches.includes(candidate) && firstGivenAndFamilyMatch(firstGiven, family, candidate)
  ));
  if (ambiguousNameMatches) {
    return null;
  }

  if (exactNameMatches.length === 1) {
    return exactNameMatches[0];
  }

  if (exactNameMatches.length > 1 && affiliation) {
    const exactWithAffiliation = exactNameMatches.filter((candidate) => {
      return getCandidateAffiliations(candidate)
        .some((candidateAffiliation) => affiliationLooksSimilar(affiliation, candidateAffiliation));
    });
    if (exactWithAffiliation.length === 1) {
      return exactWithAffiliation[0];
    }
  }

  return null;
}

async function fetchExpandedSearch(query, rows, signal) {
  const response = await fetch(`https://pub.orcid.org/v3.0/expanded-search/?q=${encodeURIComponent(query)}&rows=${rows}`, {
    headers: {
      Accept: 'application/json',
    },
    signal,
  });

  if (!response.ok) {
    throw new Error(`ORCID search failed: ${response.status} ${response.statusText}`);
  }

  const payload = await response.json();
  const total = payload?.['num-found'];
  const results = total === 0 && payload?.['expanded-result'] === null
    ? []
    : payload?.['expanded-result'];
  if (!Array.isArray(results) || !Number.isInteger(total) || total < results.length) {
    throw new Error('ORCID search returned an invalid response.');
  }
  return { results, total };
}

export async function searchOrcidCandidates(author, { signal } = {}) {
  const query = buildOrcidQuery(author);
  if (!query) {
    return { suggestions: [], preferred: null, incomplete: false };
  }

  const { results, total } = await fetchExpandedSearch(query, ORCID_SEARCH_ROW_LIMIT, signal);
  let candidates = results.map((result) => normalizeCandidate(result)).filter(Boolean);
  const incomplete = results.length < total || candidates.length < results.length;
  let preferred = incomplete ? null : pickPreferredOrcidCandidate(author, candidates);

  if (incomplete) {
    const exactQuery = buildOrcidQueryForAuthor(author, false);
    if (exactQuery !== query) {
      const exactResults = await fetchExpandedSearch(exactQuery, ORCID_SEARCH_ROW_LIMIT, signal);
      const exactCandidates = exactResults.results.map((result) => normalizeCandidate(result)).filter(Boolean);
      const exactIncomplete = exactResults.results.length < exactResults.total
        || exactCandidates.length < exactResults.results.length;
      if (!exactIncomplete) {
        preferred = pickPreferredOrcidCandidate(author, exactCandidates);
      }
      // The truncated prefix results may omit exact-name records, so rank both sets.
      const seen = new Set(exactCandidates.map((candidate) => candidate.orcid));
      candidates = [...exactCandidates, ...candidates.filter((candidate) => !seen.has(candidate.orcid))];
    }
  }

  return {
    suggestions: rankCandidates(candidates, author).slice(0, 5),
    preferred,
    // Still true when the exact query completed: prefix variants were not all checked.
    incomplete,
  };
}

export async function searchOrcidAffiliations(orcid, { signal } = {}) {
  const id = stripOrcidUrl(orcid).toUpperCase();
  if (!id || !isValidOrcidFormat(id)) {
    throw new Error('Enter a valid ORCID before suggesting affiliations.');
  }
  const { results, total } = await fetchExpandedSearch(`orcid:${id}`, 2, signal);
  if (total === 0) {
    throw new Error('No public ORCID record was found for this identifier.');
  }
  const candidate = normalizeCandidate(results[0]);
  if (total !== 1 || results.length !== 1 || normalizeOrcid(candidate?.orcid) !== normalizeOrcid(id)) {
    throw new Error('ORCID search returned an invalid response.');
  }
  return candidate.affiliations;
}

export function createOrcidLookupController() {
  let enabled = true;
  let generation = 0;
  const pending = new Set();

  return {
    get enabled() {
      return enabled;
    },
    get generation() {
      return generation;
    },
    setEnabled(value) {
      if (enabled === value) {
        return;
      }

      enabled = value;
      generation += 1;
      if (!enabled) {
        for (const controller of pending) {
          controller.abort();
        }
      }
    },
    async search(author) {
      if (!enabled) {
        throw new Error('ORCID lookup is disabled.');
      }

      const controller = new AbortController();
      pending.add(controller);
      try {
        return await searchOrcidCandidates(author, { signal: controller.signal });
      } finally {
        pending.delete(controller);
      }
    },
    async searchAffiliations(orcid) {
      if (!enabled) {
        throw new Error('ORCID lookup is disabled.');
      }

      const controller = new AbortController();
      pending.add(controller);
      try {
        return await searchOrcidAffiliations(orcid, { signal: controller.signal });
      } finally {
        pending.delete(controller);
      }
    },
  };
}