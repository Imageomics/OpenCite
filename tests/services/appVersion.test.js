import test from 'node:test';
import assert from 'node:assert/strict';
import packageJson from '../../package.json' with { type: 'json' };

import { APP_VERSION } from '../../src/appVersion.js';

test('APP_VERSION matches the package version', () => {
  assert.equal(APP_VERSION, packageJson.version);
});
