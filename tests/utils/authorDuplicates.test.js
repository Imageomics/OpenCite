import test from 'node:test';
import assert from 'node:assert/strict';
import { existingAuthorOrcidSuggestions, findOrcidMergeConflicts, findPossibleAuthorDuplicates, mergeAuthorsByOrcid, remapAuthorSuggestions, remapAuthorTouchedFields } from '../../src/utils/authorDuplicates.js';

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
  assert.deepEqual(remapAuthorTouchedFields({ title: true, 'authors.0.orcid': false, 'authors.2.orcid': true }, merged.indexMap), { title: true, 'authors.0.orcid': true });
});

test('flags name-only, middle-initial and conflicting matching ORCID entries without automatically merging', () => {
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

test('merges conflicting matching ORCIDs only with explicit choices for every conflict', () => {
  const authors = [
    { givenNames: 'Jane', familyNames: 'Doe', orcid: '0000-0002-1825-0097', affiliation: 'First' },
    { givenNames: 'Other', familyNames: 'Person', orcid: '', affiliation: '' },
    { givenNames: 'Janet', familyNames: 'Doe', orcid: 'https://orcid.org/0000-0002-1825-0097', affiliation: 'Second' },
    { givenNames: 'Jane', familyNames: 'Doe', orcid: '0000-0002-1825-0097', affiliation: 'Third' },
  ];
  const orcid = 'https://orcid.org/0000-0002-1825-0097';
  const conflicts = findOrcidMergeConflicts(authors);
  assert.deepEqual(conflicts[0].indexes, [0, 2, 3]);
  assert.deepEqual(conflicts[0].fields.givenNames, [{ value: 'Jane', index: 0 }, { value: 'Janet', index: 2 }]);
  assert.equal(mergeAuthorsByOrcid(authors, { [orcid]: { givenNames: 'Janet' } }).mergedCount, 0);
  assert.equal(mergeAuthorsByOrcid(authors, { [orcid]: { givenNames: 'Janet', affiliation: 'Not an option' } }).mergedCount, 0);

  const merged = mergeAuthorsByOrcid(authors, { [orcid]: { givenNames: 'Janet', affiliation: 'Third' } });
  assert.equal(merged.mergedCount, 2);
  assert.deepEqual(merged.keptIndexes, [0, 1]);
  assert.deepEqual(merged.authors[0], { ...authors[0], givenNames: 'Janet', affiliation: 'Third' });
  assert.equal(merged.authors[1], authors[1]);
  assert.deepEqual(remapAuthorTouchedFields({
    'authors.0.orcid': false, 'authors.2.orcid': true, 'authors.3.affiliation': true, 'authors.1.givenNames': true,
  }, merged.indexMap), {
    'authors.0.orcid': true, 'authors.0.affiliation': true, 'authors.1.givenNames': true,
  });
  assert.deepEqual(remapAuthorSuggestions({ 0: { suggestions: ['stale'] }, 1: { suggestions: ['keep'] } }, merged.keptIndexes, merged.indexMap), {
    1: { suggestions: ['keep'] },
  });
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

test('offers valid ORCIDs from possible duplicate rows for explicit review', () => {
  const authors = [
    { givenNames: 'Matt', familyNames: 'Thompson', orcid: '', affiliation: '' },
    { givenNames: 'Matthew J', familyNames: 'Thompson', orcid: '0000-0003-0583-8585', affiliation: 'The Ohio State University' },
    { givenNames: 'Matthew', familyNames: 'Thompson', orcid: 'invalid', affiliation: '' },
    { givenNames: 'Zoe', familyNames: 'Thompson', orcid: '0000-0002-1825-0097', affiliation: '' },
  ];
  const pairs = findPossibleAuthorDuplicates(authors);
  assert.deepEqual(existingAuthorOrcidSuggestions(authors, 0, pairs), [{
    orcid: 'https://orcid.org/0000-0003-0583-8585',
    label: 'Matthew J Thompson',
    affiliations: ['The Ohio State University'],
    source: 'author-list',
  }]);
  assert.deepEqual(existingAuthorOrcidSuggestions(authors, 1, pairs), []);
  assert.equal(authors[0].orcid, '');
});

test('does not treat different first names with the same initial as duplicates', () => {
  const authors = [
    { givenNames: 'John', familyNames: 'Smith', orcid: '' },
    { givenNames: 'Jane', familyNames: 'Smith', orcid: '0000-0002-1825-0097' },
    { givenNames: 'J.', familyNames: 'Smith', orcid: '' },
  ];
  const pairs = findPossibleAuthorDuplicates(authors).map(({ left, right }) => `${left}-${right}`);
  assert.deepEqual(pairs, ['0-2', '1-2']);
  assert.deepEqual(existingAuthorOrcidSuggestions(authors, 0, findPossibleAuthorDuplicates(authors)), []);
});

test('offers ORCIDs from duplicate rows in canonical form', () => {
  const authors = [
    { givenNames: 'Jane', familyNames: 'Doe', orcid: '' },
    { givenNames: 'Jane', familyNames: 'Doe', orcid: '0000-0002-1694-233x' },
  ];
  const [suggestion] = existingAuthorOrcidSuggestions(authors, 0, findPossibleAuthorDuplicates(authors));
  assert.equal(suggestion.orcid, 'https://orcid.org/0000-0002-1694-233X');
});
