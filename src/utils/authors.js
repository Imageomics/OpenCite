import { toZenodoOrcid } from './orcid.js';

export function givenNamesHavePrefix(left, right) {
  const firstName = (value) => String(value ?? '').trim().toLowerCase().split(/\s+/)[0];
  const a = firstName(left);
  const b = firstName(right);
  return a !== b && Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a));
}

export function normalizeNameToken(value) {
  return String(value ?? '')
    .trim()
    .replace(/[\t ]+/g, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function authorMatchMetadata(author) {
  const givenNames = normalizeNameToken(author?.givenNames);
  const familyNames = normalizeNameToken(author?.familyNames);
  const givenTokens = givenNames.split(' ').filter(Boolean);
  const familyTokens = familyNames.split(' ').filter(Boolean);

  return {
    givenNames,
    familyNames,
    givenFirst: givenTokens[0] ?? '',
    givenInitials: givenTokens.map((token) => token[0]).join(''),
    givenIsInitials: givenTokens.length > 0 && givenTokens.every((token) => token.length === 1),
    familyLast: familyTokens[familyTokens.length - 1] ?? '',
    fullName: [givenNames, familyNames].filter(Boolean).join(' ').trim(),
  };
}

export function authorsLikelyMatch(sourceAuthor, contributorAuthor) {
  const source = authorMatchMetadata(sourceAuthor);
  const contributor = authorMatchMetadata(contributorAuthor);

  if (!source.familyLast || !contributor.familyLast || source.familyLast !== contributor.familyLast) {
    return false;
  }

  if (source.givenNames && contributor.givenNames && source.givenNames === contributor.givenNames) {
    return true;
  }

  if (source.givenFirst && contributor.givenFirst && source.givenFirst === contributor.givenFirst) {
    return true;
  }

  // Initials only match when one side is written as initials ("J. Smith" vs
  // "John Smith"); "John Smith" and "Jane Smith" are different people.
  if (
    source.givenInitials
    && source.givenInitials === contributor.givenInitials
    && (source.givenIsInitials || contributor.givenIsInitials)
  ) {
    return true;
  }

  return Boolean(source.fullName && contributor.fullName && source.fullName === contributor.fullName);
}

function normalizeAuthorsInput(authorsInput) {
  if (!Array.isArray(authorsInput)) {
    return [];
  }

  return authorsInput.map((author) => ({
    givenNames: String(author?.givenNames ?? ''),
    familyNames: String(author?.familyNames ?? ''),
    orcid: String(author?.orcid ?? ''),
    affiliation: String(author?.affiliation ?? ''),
  }));
}

export function parseAuthors(authorsInput) {
  return normalizeAuthorsInput(authorsInput)
    .filter((author) => author.givenNames || author.familyNames)
    .map((author) => {
      const givenNames = author.givenNames;
      const familyNames = author.familyNames;
      const orcid = author.orcid;
      const affiliation = author.affiliation;
      const zenodoName = givenNames && familyNames
        ? `${familyNames}, ${givenNames}`
        : familyNames || givenNames;

      return {
        givenNames,
        familyNames,
        citationAuthor: {
          'given-names': givenNames,
          'family-names': familyNames,
          orcid,
        },
        zenodoName,
        zenodoOrcid: toZenodoOrcid(orcid),
        zenodoAffiliation: affiliation,
      };
    });
}
