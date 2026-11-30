import test from 'node:test';
import assert from 'node:assert/strict';

import { APP_VERSION } from '../../src/appVersion.js';
import { toCitationCff } from '../../src/services/citation.js';

test('APP_VERSION is defined', () => {
  assert.ok(APP_VERSION);
});

test('CITATION.cff starts with the OpenCite generation comment', () => {
  const cff = toCitationCff({
    title: 'T',
    authors: [],
    keywords: [],
    version: '1.0.0',
    license: 'MIT',
  });

  assert.equal(
    cff.split('\n')[0],
    `# Generated with OpenCite (https://imageomics.github.io/OpenCite/) version ${APP_VERSION}`,
  );
});
