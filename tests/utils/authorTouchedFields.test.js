import assert from 'node:assert/strict';
import test from 'node:test';

import {
  removeAuthorTouchedFields,
  reorderAuthorTouchedFields,
} from '../../src/utils/authorTouchedFields.js';

test('reordering authors moves their touched field flags with them', () => {
  const touched = {
    title: true,
    authors: true,
    'authors.0.orcid': true,
    'authors.1.givenNames': true,
  };

  assert.deepEqual(reorderAuthorTouchedFields(touched, 0, 1), {
    title: true,
    authors: true,
    'authors.1.orcid': true,
    'authors.0.givenNames': true,
  });
});

test('reordering preserves both authors when the same field was touched', () => {
  const touched = {
    'authors.0.orcid': true,
    'authors.1.orcid': true,
  };

  assert.deepEqual(reorderAuthorTouchedFields(touched, 0, 1), {
    authors: true,
    'authors.0.orcid': true,
    'authors.1.orcid': true,
  });
});

test('removing an author drops its flags, shifts later flags, and marks authors touched', () => {
  const touched = {
    title: true,
test('removing an author drops its flags, shifts later flags, and marks authors touched', () => {
  const touched = {
    'authors.0.orcid': true,
    'authors.1.orcid': true,
    'authors.2.givenNames': true,
  };

  assert.deepEqual(removeAuthorTouchedFields(touched, 1), {
    title: true,
    'authors.0.orcid': true,
    'authors.1.givenNames': true,
    authors: true,
  });
});

test('removing an author preserves later touched fields regardless of insertion order', () => {
  const touched = {
    'authors.1.orcid': true,
    'authors.0.orcid': true,
  };

  assert.deepEqual(removeAuthorTouchedFields(touched, 0), {
    authors: true,
    'authors.0.orcid': true,
  });
});
