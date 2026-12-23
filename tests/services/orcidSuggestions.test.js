import assert from 'node:assert/strict';
import test from 'node:test';

import {
  INCOMPLETE_ORCID_SEARCH,
  resolveOrcidSuggestionsForAuthors,
} from '../../src/services/orcidSuggestions.js';

test('resolves imported ORCID suggestions concurrently with a bounded batch size', async () => {
  const authors = Array.from({ length: 7 }, (_, index) => ({
    givenNames: `Given${index}`,
    familyNames: `Person${index}`,
  }));
  let activeLookups = 0;
  let maxActiveLookups = 0;
  const lookup = {
    enabled: true,
    generation: 1,
    async search(author) {
      activeLookups += 1;
      maxActiveLookups = Math.max(maxActiveLookups, activeLookups);
      await new Promise((resolve) => setImmediate(resolve));
      activeLookups -= 1;

      if (author.givenNames === 'Given0') {
        throw new Error('Temporary ORCID error');
      }
      if (author.givenNames === 'Given1') {
        return {
          suggestions: [],
          preferred: {
            orcid: 'https://orcid.org/0000-0002-1825-0097',
            affiliations: ['Example University'],
          },
          incomplete: false,
        };
      }
      if (author.givenNames === 'Given2') {
        return {
          suggestions: [{ orcid: 'https://orcid.org/0000-0003-0583-8585' }],
          preferred: null,
          incomplete: true,
        };
      }
      return { suggestions: [], preferred: null, incomplete: false };
    },
  };

  const result = await resolveOrcidSuggestionsForAuthors({ title: 'Example', authors }, lookup);

  assert.equal(maxActiveLookups, 5);
  assert.equal(result.form.authors[1].orcid, 'https://orcid.org/0000-0002-1825-0097');
  assert.deepEqual(result.affiliations, {
    'https://orcid.org/0000-0002-1825-0097': ['Example University'],
  });
  assert.equal(result.suggestions[0].error, 'Temporary ORCID error');
  assert.equal(result.suggestions[2].error, INCOMPLETE_ORCID_SEARCH);
  assert.equal(result.suggestions[2].suggestions[0].orcid, 'https://orcid.org/0000-0003-0583-8585');
});
