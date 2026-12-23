import { findPossibleAuthorDuplicates } from '../utils/authorDuplicates.js';
import { normalizeOrcid } from '../utils/orcid.js';

const ORCID_SEARCH_CONCURRENCY = 5;

export const INCOMPLETE_ORCID_SEARCH = 'Not all ORCID results could be checked. Refine the name and review suggestions manually.';

export async function resolveOrcidSuggestionsForAuthors(nextForm, lookup) {
  const generation = lookup.generation;
  const authors = Array.isArray(nextForm.authors) ? nextForm.authors : [];
  const nextAuthors = [...authors];
  const nextSuggestions = {};
  const nextAffiliations = {};
  const ambiguousAuthors = new Set(
    findPossibleAuthorDuplicates(authors).flatMap(({ left, right }) => [left, right]),
  );
  const lookupTargets = authors
    .map((author, index) => ({ author, index }))
    .filter(({ author }) => (
      !String(author?.orcid ?? '').trim()
      && String(author?.givenNames ?? '').trim()
      && String(author?.familyNames ?? '').trim()
    ));

  for (let start = 0; start < lookupTargets.length; start += ORCID_SEARCH_CONCURRENCY) {
    if (!lookup.enabled || lookup.generation !== generation) {
      return { form: nextForm, suggestions: {}, affiliations: {} };
    }

    const batch = await Promise.all(
      lookupTargets.slice(start, start + ORCID_SEARCH_CONCURRENCY).map(async ({ author, index }) => {
        try {
          return { index, result: await lookup.search(author) };
        } catch (error) {
          return { index, error };
        }
      }),
    );

    if (!lookup.enabled || lookup.generation !== generation) {
      return { form: nextForm, suggestions: {}, affiliations: {} };
    }

    for (const outcome of batch) {
      const { index } = outcome;
      if ('error' in outcome) {
        nextSuggestions[index] = {
          loading: false,
          suggestions: [],
          error: outcome.error instanceof Error ? outcome.error.message : 'ORCID search failed.',
        };
        continue;
      }

      const { suggestions, preferred, incomplete } = outcome.result;
      if (preferred && !ambiguousAuthors.has(index)) {
        nextAuthors[index] = {
          ...nextAuthors[index],
          orcid: preferred.orcid,
        };
        if (preferred.affiliations?.length) {
          nextAffiliations[normalizeOrcid(preferred.orcid)] = preferred.affiliations;
        }
        continue;
      }

      if (suggestions.length > 0 || incomplete) {
        nextSuggestions[index] = {
          loading: false,
          suggestions,
          error: incomplete ? INCOMPLETE_ORCID_SEARCH : '',
        };
      }
    }
  }

  return {
    form: {
      ...nextForm,
      authors: nextAuthors,
    },
    suggestions: nextSuggestions,
    affiliations: nextAffiliations,
  };
}
