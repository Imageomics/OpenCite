import { toZenodoOrcid } from './orcid.js';

export function givenNamesHavePrefix(left, right) {
  const firstName = (value) => String(value ?? '').trim().toLowerCase().split(/\s+/)[0];
  const a = firstName(left);
  const b = firstName(right);
  return a !== b && Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a));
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
