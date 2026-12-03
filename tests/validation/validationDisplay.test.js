import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

test('required fields stay neutral until touched or export validation is requested', async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: 'custom' });
  try {
    const { MetadataForm } = await vite.ssrLoadModule('/src/components/MetadataForm.jsx');
    const form = {
      title: '', authors: [], typeOfWork: 'software', version: '0.1.0',
      publicationDate: '', license: '', grants: '', abstract: '', keywords: '',
      repositoryCode: '', doi: '', references: '',
    };
    const errors = {
      title: 'Title is required',
      authors: 'Author is required',
      typeOfWork: 'Type is required',
      version: 'Version is required',
      publicationDate: 'Publication date is required',
      license: 'License is required',
    };
    const props = {
      form, errors, typeOptions: [], licenseOptions: [], orcidSuggestions: {}, grantSuggestions: [],
      updateField: () => {}, updateAuthorField: () => {},
    };

    const initial = renderToStaticMarkup(createElement(MetadataForm, props));
    assert.match(initial, /Title\*/);
    assert.match(initial, /Authors\*/);
    assert.match(initial, /<span>Publication date\*<\/span>/);
    assert.doesNotMatch(initial, /Title is required|Author is required|Type is required|Version is required|Publication date is required|License is required|input-error/);
    assert.match(initial, /name="title"[^>]*aria-invalid="false"/);
    assert.match(initial, /name="publicationDate"[^>]*aria-invalid="false"/);

    const touched = renderToStaticMarkup(createElement(MetadataForm, {
      ...props,
      touchedFields: { title: true, typeOfWork: true, version: true, publicationDate: true, license: true },
    }));
    assert.match(touched, /Title is required/);
    assert.doesNotMatch(touched, /Author is required/);
    assert.match(touched, /Type is required/);
    assert.match(touched, /Version is required/);
    assert.match(touched, /Publication date is required/);
    assert.match(touched, /name="publicationDate"[^>]*aria-invalid="true"/);
    assert.match(touched, /License is required/);

    const attemptedExport = renderToStaticMarkup(createElement(MetadataForm, { ...props, showValidationErrors: true }));
    assert.match(attemptedExport, /Title is required/);
    assert.match(attemptedExport, /Author is required/);
    assert.match(attemptedExport, /Type is required/);
    assert.match(attemptedExport, /Version is required/);
    assert.match(attemptedExport, /Publication date is required/);
    assert.match(attemptedExport, /name="publicationDate"[^>]*aria-invalid="true"/);
    assert.match(attemptedExport, /License is required/);
    assert.match(attemptedExport, /name="title"[^>]*aria-invalid="true"/);
  } finally {
    await vite.close();
  }
});