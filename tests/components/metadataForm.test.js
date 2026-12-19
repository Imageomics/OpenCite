import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

test('ORCID-only contributor candidates display their GitHub login', async () => {
  const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' });
  try {
    const { AuthorCandidates } = await server.ssrLoadModule('/src/components/AuthorCandidates.jsx');
    const orcid = 'https://orcid.org/0000-0002-1825-0097';
    const markup = renderToStaticMarkup(React.createElement(AuthorCandidates, {
      authors: [{ givenNames: '', familyNames: '', orcid }],
      candidates: [{
        id: orcid, login: 'jane-doe-42', givenNames: '', familyNames: '', orcid,
        sources: ['github-contributor'], reason: 'GitHub contributor',
      }],
      onToggle: () => {},
    }));
    assert.match(markup, /@jane-doe-42/);
    assert.match(markup, /type="checkbox" checked=""/);
  } finally {
    await server.close();
  }
});

test('ORCID suggestions show names and affiliations, and lookup can be disabled', async () => {
  const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' });
  try {
    const { MetadataForm } = await server.ssrLoadModule('/src/components/MetadataForm.jsx');
    const form = {
      authors: [{ givenNames: 'Jane', familyNames: 'Doe', orcid: '', affiliation: '' }],
    };
    const candidate = {
      label: 'Jane Doe',
      orcid: 'https://orcid.org/0000-0000-0000-0001',
      affiliations: ['First University', 'Second Institute'],
    };
    const props = {
      form,
      typeOptions: [],
      licenseOptions: [],
      orcidSuggestions: { 0: { suggestions: [candidate] } },
      orcidLookupEnabled: true,
      changeOrcidLookup: () => {},
    };
    const enabled = renderToStaticMarkup(React.createElement(MetadataForm, props));
    assert.match(enabled, /Jane Doe/);
    assert.match(enabled, /First University; Second Institute/);
    assert.match(enabled, /ORCID: 0000-0000-0000-0001/);
    assert.match(enabled, /type="checkbox" checked=""/);

    const withAffiliations = {
      ...props,
      form: { authors: [{ ...form.authors[0], orcid: candidate.orcid }] },
      orcidSuggestions: {},
      orcidAffiliations: { [candidate.orcid]: candidate.affiliations },
    };
    const offered = renderToStaticMarkup(React.createElement(MetadataForm, withAffiliations));
    assert.match(offered, /Choose ORCID affiliations for Jane Doe \(optional\)/);
    assert.match(offered, /type="checkbox"[^>]*\/><span>First University<\/span>/);
    assert.match(offered, /type="checkbox"[^>]*\/><span>Second Institute<\/span>/);
    assert.match(offered, /disabled="">Use selected affiliations/);

    const alreadyFilled = renderToStaticMarkup(React.createElement(MetadataForm, {
      ...withAffiliations,
      form: { authors: [{ ...withAffiliations.form.authors[0], affiliation: 'Existing University' }] },
    }));
    assert.doesNotMatch(alreadyFilled, /Choose ORCID affiliations/);

    const differentOrcid = renderToStaticMarkup(React.createElement(MetadataForm, {
      ...withAffiliations,
      form: { authors: [{ ...form.authors[0], orcid: '0000-0002-1825-0097' }] },
    }));
    assert.doesNotMatch(differentOrcid, /Choose ORCID affiliations/);
    assert.match(differentOrcid, /Suggest affiliations/);

    const unavailable = renderToStaticMarkup(React.createElement(MetadataForm, {
      ...withAffiliations,
      orcidAffiliations: {},
      affiliationLookupStatus: { [candidate.orcid]: { error: 'No public affiliations are listed for this ORCID.' } },
    }));
    assert.match(unavailable, /No public affiliations are listed/);
    assert.doesNotMatch(alreadyFilled, /Suggest affiliations/);

    const disabled = renderToStaticMarkup(React.createElement(MetadataForm, {
      ...props,
      orcidLookupEnabled: false,
      orcidSuggestions: {},
    }));
    assert.match(disabled, /disabled="">Suggest ORCID/);

    const duplicates = renderToStaticMarkup(React.createElement(MetadataForm, {
      ...props,
      form: {
        authors: [
          { givenNames: 'Jane', familyNames: 'Doe', orcid: '', affiliation: '' },
          { givenNames: 'Jane M.', familyNames: 'Doe', orcid: '', affiliation: '' },
        ],
      },
    }));
    assert.match(duplicates, /Review possible duplicate authors/);
    assert.match(duplicates, /Rows 1 and 2/);

    const sameOrcidDuplicates = renderToStaticMarkup(React.createElement(MetadataForm, {
      ...props,
      form: {
        authors: [
          { givenNames: 'Jane', familyNames: 'Doe', orcid: '0000-0002-1825-0097', affiliation: '' },
          { givenNames: 'Jane', familyNames: 'Doe', orcid: '0000-0002-1825-0097', affiliation: '' },
        ],
      },
      orcidActionsDisabled: true,
    }));
    assert.match(sameOrcidDuplicates, /disabled="">Merge authors with matching ORCIDs/);

    const conflictingDuplicates = renderToStaticMarkup(React.createElement(MetadataForm, {
      ...props,
      form: {
        authors: [
          { givenNames: 'Jane', familyNames: 'Doe', orcid: '0000-0002-1825-0097', affiliation: 'First' },
          { givenNames: 'Janet', familyNames: 'Doe', orcid: '0000-0002-1825-0097', affiliation: 'Second' },
        ],
      },
    }));
    assert.match(conflictingDuplicates, /Choose details for rows 1, 2/);
    assert.match(conflictingDuplicates, /Row 1: Jane/);
    assert.match(conflictingDuplicates, /Row 2: Janet/);
    assert.match(conflictingDuplicates, /Row 1: First/);
    assert.match(conflictingDuplicates, /Row 2: Second/);
    assert.match(conflictingDuplicates, /disabled="">Merge authors with matching ORCIDs/);

    const existingOrcid = renderToStaticMarkup(React.createElement(MetadataForm, {
      ...props,
      form: {
        authors: [
          { givenNames: 'Matt', familyNames: 'Thompson', orcid: '', affiliation: '' },
          { givenNames: 'Matthew J', familyNames: 'Thompson', orcid: '0000-0003-0583-8585', affiliation: 'The Ohio State University' },
        ],
      },
      orcidSuggestions: { 0: { suggestions: [{ orcid: 'https://orcid.org/0000-0003-0583-8585', label: 'Duplicate search result' }] } },
      orcidLookupEnabled: false,
    }));
    assert.match(existingOrcid, /Already listed for another author; confirm this is the same person/);
    assert.match(existingOrcid, /ORCID: 0000-0003-0583-8585/);
    assert.doesNotMatch(existingOrcid, /Duplicate search result/);
  } finally {
    await server.close();
  }
});

const noop = () => {};

test('release tag mismatch is explained without changing the citation version', async () => {
  const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' });
  try {
    const { MetadataForm } = await server.ssrLoadModule('/src/components/MetadataForm.jsx');
    const form = {
      title: 'OpenCite',
      abstract: '',
      authors: [],
      typeOfWork: 'software',
      customTypeOfWork: '',
      version: '2.0.0',
      publicationDate: '',
      license: 'MIT',
      repositoryCode: 'https://github.com/Imageomics/OpenCite',
      releaseTag: 'v1.1.0',
      releaseCommit: '',
      doi: '',
      keywords: '',
      references: '',
      grants: '',
    };
    const props = {
      form,
      typeOptions: [{ value: 'software', label: 'Software' }],
      licenseOptions: ['MIT'],
      updateField: noop,
      updateAuthorField: noop,
      appendGrantSuggestion: noop,
      appendAllGrantSuggestions: noop,
      suggestOrcid: noop,
      applySuggestedOrcid: noop,
      reorderAuthor: noop,
      addAuthor: noop,
      removeAuthor: noop,
    };

    const mismatch = renderToStaticMarkup(React.createElement(MetadataForm, props));
    assert.match(mismatch, /id="metadata-form"/);
    assert.match(mismatch, /tabindex="-1"/);
    assert.match(mismatch, /role="status"/);
    assert.match(mismatch, /The GitHub tag &quot;v1\.1\.0&quot; does not match the cited version &quot;2\.0\.0&quot;/);
    assert.match(mismatch, /Version to cite\*/);
    assert.match(mismatch, /GitHub release tag/);

    const matching = renderToStaticMarkup(React.createElement(MetadataForm, {
      ...props,
      form: { ...form, releaseTag: 'v2.0.0' },
    }));
    assert.doesNotMatch(matching, /release-tag-warning/);
  } finally {
    await server.close();
  }
});
