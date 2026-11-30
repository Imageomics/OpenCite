import test from 'node:test';
import assert from 'node:assert/strict';
import { findPossibleAuthorDuplicates, mergeAuthorsByOrcid, remapAuthorSuggestions, remapAuthorTouchedFields } from '../../src/utils/authorDuplicates.js';

test('merges matching valid ORCIDs without losing missing author details or order', () => {
  const authors = [
    { givenNames: 'Jane', familyNames: 'Doe', orcid: '0000-0002-1825-0097', affiliation: '' },
    { givenNames: 'John', familyNames: 'Smith', orcid: '', affiliation: '' },
    { givenNames: 'Jane', familyNames: 'Doe', orcid: 'https://orcid.org/0000-0002-1825-0097', affiliation: 'Institute' },
  ];
  const merged = mergeAuthorsByOrcid(authors);
  assert.equal(merged.mergedCount, 1);
  assert.deepEqual(merged.keptIndexes, [0, 1]);
  assert.equal(merged.authors[0].affiliation, 'Institute');
  assert.equal(merged.authors[1], authors[1]);
  assert.deepEqual(remapAuthorSuggestions({ 0: { suggestions: [] }, 1: { loading: true }, 2: { suggestions: ['old'] } }, merged.keptIndexes), { 0: { suggestions: [] } });
  assert.deepEqual(remapAuthorTouchedFields({ title: true, 'authors.0.orcid': true, 'authors.2.orcid': true }, merged.keptIndexes), { title: true, 'authors.0.orcid': true });
});

test('flags name-only, middle-initial and conflicting-ORCID matches without merging', () => {
  const authors = [
    { givenNames: 'Matthew', familyNames: 'Thompson', orcid: '', affiliation: '' },
    { givenNames: 'Matthew M.', familyNames: 'Thompson', orcid: '', affiliation: '' },
    { givenNames: 'Jane', familyNames: 'Doe', orcid: '0000-0002-1825-0097', affiliation: 'First' },
    { givenNames: 'Jane', familyNames: 'Doe', orcid: '0000-0002-1825-0097', affiliation: 'Second' },
  ];
  assert.deepEqual(findPossibleAuthorDuplicates(authors), [
    { left: 0, right: 1, sameOrcid: false },
    { left: 2, right: 3, sameOrcid: true },
  ]);
  assert.equal(mergeAuthorsByOrcid(authors).mergedCount, 0);
});

test('does not merge invalid ORCIDs or flag same-name authors with different valid ORCIDs', () => {
  const authors = [
    { givenNames: 'Jane', familyNames: 'Doe', orcid: '0000-0002-1825-0097' },
    { givenNames: 'Jane', familyNames: 'Doe', orcid: '0000-0001-5109-3700' },
    { givenNames: 'John', familyNames: 'Smith', orcid: 'invalid' },
    { givenNames: 'John', familyNames: 'Smith', orcid: 'invalid' },
  ];
  assert.equal(mergeAuthorsByOrcid(authors).mergedCount, 0);
  assert.deepEqual(findPossibleAuthorDuplicates(authors), [{ left: 2, right: 3, sameOrcid: false }]);
});

test('flags short and full first-name variants for review without merging', () => {
  const authors = [
    { givenNames: 'Matt', familyNames: 'Thompson', orcid: '' },
    { givenNames: 'Matthew J.', familyNames: 'Thompson', orcid: '0000-0003-0583-8585' },
    { givenNames: 'Matthew', familyNames: 'Thompson', orcid: '' },
    { givenNames: 'Zoe', familyNames: 'Thompson', orcid: '' },
  ];
  assert.deepEqual(findPossibleAuthorDuplicates(authors), [
    { left: 0, right: 1, sameOrcid: false },
    { left: 0, right: 2, sameOrcid: false },
    { left: 1, right: 2, sameOrcid: false },
  ]);
  assert.equal(mergeAuthorsByOrcid(authors).mergedCount, 0);
});
