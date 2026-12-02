import { useMemo, useState } from 'react';
import { normalizeOrcid } from '../utils/orcid.js';
import { releaseTagMatchesVersion } from '../metadata/releaseTag.js';
import { existingAuthorOrcidSuggestions, findOrcidMergeConflicts, findPossibleAuthorDuplicates } from '../utils/authorDuplicates.js';

const authorFieldLabels = {
  givenNames: 'Given names',
  familyNames: 'Family names',
  affiliation: 'Affiliation',
};

function OrcidMergeControls({ conflicts, disabled, onMerge }) {
  const [choices, setChoices] = useState({});
  const complete = conflicts.every(({ orcid, fields }) => (
    Object.entries(fields).every(([field, options]) => (
      options.some(({ value }) => value === choices[orcid]?.[field])
    ))
  ));

  return (
    <>
      {conflicts.map(({ orcid, indexes, fields }) => (
        <fieldset key={orcid}>
          <legend>Choose details for rows {indexes.map((index) => index + 1).join(', ')} (ORCID: {orcid})</legend>
          {Object.entries(fields).map(([field, options]) => (
            <label key={field}>
              <span>{authorFieldLabels[field]}</span>
              <select
                value={choices[orcid]?.[field] ?? ''}
                onChange={(event) => {
                  const value = event.target.value;
                  setChoices((current) => ({
                    ...current,
                    [orcid]: { ...current[orcid], [field]: value },
                  }));
                }}
              >
                <option value="">Choose a value</option>
                {options.map(({ value, index }) => (
                  <option key={index} value={value}>Row {index + 1}: {value}</option>
                ))}
              </select>
            </label>
          ))}
        </fieldset>
      ))}
      <button type="button" className="secondary" disabled={disabled || !complete} onClick={() => onMerge(choices)}>
        Merge authors with matching ORCIDs
      </button>
    </>
  );
}

function OrcidAffiliationPicker({ options, name, onApply }) {
  const [selected, setSelected] = useState([]);
  const uniqueOptions = [...new Set(options)];
  const selectedOptions = uniqueOptions.filter((option) => selected.includes(option));

  function toggle(option, checked) {
    setSelected((current) => checked
      ? [...current, option]
      : current.filter((value) => value !== option));
  }

  return (
    <fieldset className="orcid-affiliation-options">
      <legend>Choose ORCID affiliations for {name} (optional)</legend>
      {uniqueOptions.map((option) => (
        <label key={option} className="orcid-affiliation-option">
          <input
            type="checkbox"
            checked={selected.includes(option)}
            onChange={(event) => toggle(option, event.target.checked)}
          />
          <span>{option}</span>
        </label>
      ))}
      <button
        type="button"
        className="secondary"
        disabled={selectedOptions.length === 0}
        onClick={() => onApply(selectedOptions.join('; '))}
      >
        Use selected affiliations
      </button>
    </fieldset>
  );
}

export function MetadataForm({
  form,
  typeOptions,
  licenseOptions,
  grantSuggestions = [],
  errors = {},
  touchedFields = {},
  formRef,
  importedMetadataAvailable = false,
  orcidActionsDisabled = false,
  orcidSuggestions = {},
  orcidAffiliations = {},
  affiliationLookupStatus = {},
  orcidLookupEnabled,
  changeOrcidLookup,
  updateField,
  appendGrantSuggestion,
  appendAllGrantSuggestions,
  updateAuthorField,
  mergeDuplicateAuthors,
  authorMergeNotice,
  suggestOrcid,
  suggestAffiliations,
  applySuggestedOrcid,
  reorderAuthor,
  addAuthor,
  removeAuthor,
}) {
  const AUTHORS_VISIBLE_BY_DEFAULT = 3;
  const [showAllAuthors, setShowAllAuthors] = useState(true);
  const [expandedAuthors, setExpandedAuthors] = useState({});

  const totalAuthors = Array.isArray(form.authors) ? form.authors.length : 0;
  const possibleDuplicates = useMemo(
    () => findPossibleAuthorDuplicates(form.authors ?? []),
    [form.authors],
  );
  const orcidMergeConflicts = useMemo(
    () => findOrcidMergeConflicts(form.authors ?? []),
    [form.authors],
  );
  const visibleAuthorCount = showAllAuthors ? totalAuthors : Math.min(totalAuthors, AUTHORS_VISIBLE_BY_DEFAULT);
  const hiddenAuthorCount = Math.max(0, totalAuthors - visibleAuthorCount);
  const hasTouchedField = (field) => Boolean(touchedFields[field]);
  const hasTouchedAuthorField = (index, field) => Boolean(touchedFields[`authors.${index}.${field}`]);
  const shouldShowFieldError = (field) => Boolean(errors[field]) && (hasTouchedField(field) || importedMetadataAvailable);
  const shouldShowAuthorFieldError = (index, field) => Boolean(errors[`authorOrcid`]?.[index]) && (hasTouchedAuthorField(index, field) || importedMetadataAvailable);

  function toggleAuthorExpanded(index) {
    setExpandedAuthors((current) => ({
      ...current,
      [index]: !current[index],
    }));
  }

  return (
    <form
      ref={formRef}
      id="metadata-form"
      className="form-grid"
      tabIndex={-1}
      aria-label="Metadata editor"
      onSubmit={(event) => event.preventDefault()}
    >
      <p className="full-width required-note">* required for valid metadata export</p>

      <section className="full-width form-section" aria-labelledby="section-basics-title">
        <header className="section-header">
          <p className="section-step">1. Basics</p>
          <h3 id="section-basics-title">Core project details</h3>
          <p className="section-lede">Start with what this work is and how people should reference it.</p>
        </header>
        <div className="section-grid">
          <label className={`full-width ${shouldShowFieldError('title') ? 'field-error' : ''}`}>
            <span>Title*</span>
            <input
              className={shouldShowFieldError('title') ? 'input-error' : ''}
              name="title"
              value={form.title}
              onChange={updateField}
              placeholder="Project title"
              aria-invalid={Boolean(shouldShowFieldError('title'))}
            />
            {(hasTouchedField('title') || importedMetadataAvailable) && errors.title ? <small className="error-text">{errors.title}</small> : null}
          </label>

          <label className="full-width">
            <span>Abstract</span>
            <textarea
              name="abstract"
              value={form.abstract}
              onChange={updateField}
              rows="6"
              placeholder="Short description of the work"
            />
          </label>
        </div>
      </section>

      <section className="full-width form-section" aria-labelledby="section-authors-title">
        <header className="section-header">
          <p className="section-step">2. Creators</p>
          <h3 id="section-authors-title">Author list and ORCID</h3>
          <p className="section-lede">Add authors in publication order, then enrich with ORCID and affiliation.</p>
        </header>
        <label className="orcid-lookup-toggle">
          <input type="checkbox" checked={orcidLookupEnabled} onChange={changeOrcidLookup} />
          <span>Enable ORCID lookup for imports and suggestions</span>
        </label>
        {authorMergeNotice && <p className="import-note" role="status">{authorMergeNotice}</p>}
        {possibleDuplicates.length > 0 && (
          <div className="export-notice export-notice-warning" role="status">
            <strong>Review possible duplicate authors</strong>
            <ul>
              {possibleDuplicates.map(({ left, right, sameOrcid }) => (
                <li key={`${left}-${right}`}>
                  Rows {left + 1} and {right + 1}: {sameOrcid
                    ? 'the ORCID matches; review the author details.'
                    : 'the names may refer to the same person, including a possible middle-name difference.'}
                </li>
              ))}
            </ul>
            {possibleDuplicates.some(({ sameOrcid }) => sameOrcid) && (
              <OrcidMergeControls
                key={JSON.stringify(form.authors)}
                conflicts={orcidMergeConflicts}
                disabled={orcidActionsDisabled}
                onMerge={mergeDuplicateAuthors}
              />
            )}
          </div>
        )}
        <div className={`authors-field full-width ${shouldShowFieldError('authors') ? 'field-error' : ''}`}>
          <span>Authors*</span>
          {totalAuthors > AUTHORS_VISIBLE_BY_DEFAULT && (
            <div className="authors-toolbar">
              <small>
                Showing {visibleAuthorCount} of {totalAuthors} author{totalAuthors === 1 ? '' : 's'}.
              </small>
              <button
                type="button"
                className="secondary"
                onClick={() => setShowAllAuthors((current) => !current)}
              >
                {showAllAuthors ? `Show fewer authors` : `Show all authors (${totalAuthors})`}
              </button>
            </div>
          )}
          <div className="authors-list">
            {form.authors.slice(0, visibleAuthorCount).map((author, index) => {
              const displayName = [author.givenNames, author.familyNames].filter(Boolean).join(' ').trim() || `Author ${index + 1}`;
              const hasOrcidError = shouldShowAuthorFieldError(index, 'orcid');
              const affiliationOptions = orcidAffiliations[normalizeOrcid(author.orcid)] ?? [];
              const affiliationStatus = affiliationLookupStatus[normalizeOrcid(author.orcid)];
              const existingSuggestions = existingAuthorOrcidSuggestions(form.authors, index, possibleDuplicates);
              const existingOrcids = new Set(existingSuggestions.map((candidate) => candidate.orcid.toLowerCase()));
              const candidateSuggestions = [
                ...existingSuggestions,
                ...(orcidSuggestions[index]?.suggestions ?? []).filter((candidate) => (
                  !existingOrcids.has(normalizeOrcid(candidate.orcid).toLowerCase())
                )),
              ];
              const shouldExpandByDefault = showAllAuthors || index < AUTHORS_VISIBLE_BY_DEFAULT || hasOrcidError;
              const isExpanded = Object.prototype.hasOwnProperty.call(expandedAuthors, index)
                ? expandedAuthors[index]
                : shouldExpandByDefault;

              return (
                <div key={author.id ?? `author-${index}`} className="author-row">
                  <div className="author-row-header">
                    <strong>{displayName}</strong>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => toggleAuthorExpanded(index)}
                    >
                      {isExpanded ? 'Hide details' : 'Show details'}
                    </button>
                  </div>

                  {isExpanded && (
                    <>
                      <input
                        value={author.givenNames}
                        onChange={(event) => updateAuthorField(index, 'givenNames', event.target.value)}
                        placeholder="Given names"
                      />
                      <input
                        value={author.familyNames}
                        onChange={(event) => updateAuthorField(index, 'familyNames', event.target.value)}
                        placeholder="Family names"
                      />
                      <input
                        value={author.orcid}
                        onChange={(event) => updateAuthorField(index, 'orcid', event.target.value)}
                        placeholder="ORCID (optional)"
                        className={shouldShowAuthorFieldError(index, 'orcid') ? 'input-error' : ''}
                        aria-invalid={Boolean(shouldShowAuthorFieldError(index, 'orcid'))}
                      />
                      {(hasTouchedAuthorField(index, 'orcid') || importedMetadataAvailable) && errors.authorOrcid?.[index] ? <small className="error-text">{errors.authorOrcid[index]}</small> : null}
                      <div className="orcid-tools">
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => suggestOrcid(index)}
                          disabled={!orcidLookupEnabled || orcidSuggestions[index]?.loading}
                        >
                          {orcidSuggestions[index]?.loading ? 'Searching…' : 'Suggest ORCID'}
                        </button>
                        {orcidSuggestions[index]?.error ? <small className="error-text">{orcidSuggestions[index].error}</small> : null}
                        {candidateSuggestions.length > 0 ? (
                          <div className="orcid-suggestions">
                            {candidateSuggestions.map((candidate) => (
                              <button
                                key={`${candidate.orcid}-${candidate.label}`}
                                type="button"
                                className="secondary orcid-suggestion"
                                disabled={orcidActionsDisabled}
                                onClick={() => applySuggestedOrcid(index, candidate)}
                              >
                                <span>{candidate.label}</span>
                                {candidate.source === 'author-list' && <small>Already listed for another author; confirm this is the same person.</small>}
                                <small>
                                  {candidate.affiliations?.length
                                    ? candidate.affiliations.join('; ')
                                    : candidate.affiliation || 'No public affiliation listed'}
                                </small>
                                <small>ORCID: {candidate.orcid.replace('https://orcid.org/', '')}</small>
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </div>
                      <input
                        value={author.affiliation}
                        onChange={(event) => updateAuthorField(index, 'affiliation', event.target.value)}
                        placeholder="Affiliation (optional)"
                      />
                      {!String(author.affiliation ?? '').trim() && String(author.orcid ?? '').trim() && affiliationOptions.length === 0 && (
                        <div className="orcid-tools">
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => suggestAffiliations(index)}
                            disabled={!orcidLookupEnabled || affiliationStatus?.loading}
                          >
                            {affiliationStatus?.loading ? 'Searching affiliations…' : 'Suggest affiliations'}
                          </button>
                          {affiliationStatus?.error && <small className="error-text" role="status">{affiliationStatus.error}</small>}
                        </div>
                      )}
                      {!String(author.affiliation ?? '').trim() && affiliationOptions.length > 0 && (
                        <OrcidAffiliationPicker
                          key={`${author.id ?? displayName}:${normalizeOrcid(author.orcid)}`}
                          options={affiliationOptions}
                          name={displayName}
                          onApply={(affiliations) => updateAuthorField(index, 'affiliation', affiliations)}
                        />
                      )}
                      <div className="author-actions">
                        <button
                          type="button"
                          className="secondary icon-button"
                          onClick={() => reorderAuthor(index, -1)}
                          disabled={orcidActionsDisabled || index === 0}
                          aria-label={`Move author ${index + 1} up`}
                          title="Move up"
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="secondary icon-button"
                          onClick={() => reorderAuthor(index, 1)}
                          disabled={orcidActionsDisabled || index === form.authors.length - 1}
                          aria-label={`Move author ${index + 1} down`}
                          title="Move down"
                        >
                          ↓
                        </button>
                        <button type="button" className="secondary" onClick={() => removeAuthor(index)} disabled={orcidActionsDisabled}>
                          Remove author
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
          {hiddenAuthorCount > 0 && !showAllAuthors && (
            <small>
              {hiddenAuthorCount} more author{hiddenAuthorCount === 1 ? '' : 's'} hidden. Use "Show all authors" to manage the full list.
            </small>
          )}
          <button type="button" className="secondary" onClick={addAuthor}>
            Add author
          </button>
          {(hasTouchedField('authors') || importedMetadataAvailable) && errors.authors ? <small className="error-text">{errors.authors}</small> : null}
        </div>
      </section>

      <section className="full-width form-section" aria-labelledby="section-publishing-title">
        <header className="section-header">
          <p className="section-step">3. Publishing metadata</p>
          <h3 id="section-publishing-title">Version, date, license, and identifiers</h3>
          <p className="section-lede">Use release-aligned values so your exports match what users see on GitHub and Zenodo.</p>
        </header>
        <div className="publishing-groups">
          <div className="metadata-group" role="group" aria-labelledby="release-details-title">
            <h4 id="release-details-title">Release details</h4>
            <div className="metadata-fields">
              <label className={shouldShowFieldError('typeOfWork') ? 'field-error' : ''}>
                <span>Type of work*</span>
                <select
                  className={shouldShowFieldError('typeOfWork') ? 'input-error' : ''}
                  name="typeOfWork"
                  value={form.typeOfWork}
                  onChange={updateField}
                  aria-invalid={Boolean(shouldShowFieldError('typeOfWork'))}
                >
                  {typeOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                {(hasTouchedField('typeOfWork') || importedMetadataAvailable) && errors.typeOfWork ? <small className="error-text">{errors.typeOfWork}</small> : null}
              </label>

              {form.typeOfWork === 'other' && (
                <label>
                  <span>Specify type of work</span>
                  <input
                    name="customTypeOfWork"
                    value={form.customTypeOfWork}
                    onChange={updateField}
                    placeholder="e.g., protocol, poster, thesis"
                  />
                </label>
              )}

              <label className={shouldShowFieldError('version') ? 'field-error' : ''}>
                <span>Version to cite*</span>
                <input
                  className={shouldShowFieldError('version') ? 'input-error' : ''}
                  name="version"
                  value={form.version}
                  onChange={updateField}
                  placeholder="e.g. v1.2.3 or 1.2.3"
                  aria-invalid={Boolean(shouldShowFieldError('version'))}
                />
                <small>
                  This is the version written to CITATION.cff (for example, 1.2.3). It usually matches your GitHub tag, except the tag may start with <strong>v</strong>.
                  {' '}
                  <a href="https://semver.org/" target="_blank" rel="noreferrer">Learn about Semantic Versioning</a>.
                </small>
                {(hasTouchedField('version') || importedMetadataAvailable) && errors.version ? <small className="error-text">{errors.version}</small> : null}
              </label>

              <label className={shouldShowFieldError('publicationDate') ? 'field-error' : ''}>
                <span>Publication date</span>
                <input
                  className={shouldShowFieldError('publicationDate') ? 'input-error' : ''}
                  name="publicationDate"
                  value={form.publicationDate}
                  onChange={updateField}
                  placeholder="YYYY-MM-DD"
                  aria-invalid={Boolean(shouldShowFieldError('publicationDate'))}
                />
                {(hasTouchedField('publicationDate') || importedMetadataAvailable) && errors.publicationDate ? <small className="error-text">{errors.publicationDate}</small> : null}
              </label>

              <label className={shouldShowFieldError('license') ? 'field-error' : ''}>
                <span>License*</span>
                <select
                  className={shouldShowFieldError('license') ? 'input-error' : ''}
                  name="license"
                  value={form.license}
                  onChange={updateField}
                  aria-invalid={Boolean(shouldShowFieldError('license'))}
                >
                  <option value="">Select license (SPDX code)</option>
                  {licenseOptions.map((license) => (
                    <option key={license} value={license}>
                      {license}
                    </option>
                  ))}
                </select>
                {(hasTouchedField('license') || importedMetadataAvailable) && errors.license ? <small className="error-text">{errors.license}</small> : null}
              </label>
            </div>
          </div>

          <div className="metadata-group" role="group" aria-labelledby="repository-release-title">
            <h4 id="repository-release-title">Repository and release</h4>
            <div className="metadata-fields">
              <label>
                <span>Repository URL</span>
                <input
                  name="repositoryCode"
                  value={form.repositoryCode}
                  onChange={updateField}
                  placeholder="https://github.com/user/repo"
                />
              </label>

              <label>
                <span>GitHub release tag</span>
                <input
                  name="releaseTag"
                  value={form.releaseTag ?? ''}
                  onChange={updateField}
                  placeholder="e.g. v1.2.3"
                />
                <small>This is the exact Git tag on GitHub (for example, v1.2.3). It creates the release link in CITATION.cff; leave the suggested tag unless your GitHub tag is different.</small>
                {form.releaseTag && form.version && !releaseTagMatchesVersion(form.version, form.releaseTag) && (
                  <small className="release-tag-warning" role="status">
                    The GitHub tag "{form.releaseTag}" does not match the cited version "{form.version}". The citation keeps the version above and links to this tag.
                  </small>
                )}
              </label>

              <label>
                <span>Release commit hash</span>
                <input
                  name="releaseCommit"
                  value={form.releaseCommit}
                  onChange={updateField}
                  placeholder="Full commit hash tagged with this version"
                />
                <small>Used in the CITATION.cff release commit link. Filled in automatically when import finds a matching release.</small>
              </label>
            </div>
          </div>

          <div className="metadata-group" role="group" aria-labelledby="identifiers-title">
            <h4 id="identifiers-title">Identifiers and keywords</h4>
            <div className="metadata-fields">
              <label>
                <span>DOI (version-agnostic, from Zenodo)</span>
                <input name="doi" value={form.doi} onChange={updateField} placeholder="10.0000/zenodo.example.doi" />
              </label>

              <label>
                <span>Keywords</span>
                <input
                  name="keywords"
                  value={form.keywords}
                  onChange={updateField}
                  placeholder="open science, metadata, citation"
                />
              </label>
            </div>
          </div>
        </div>
      </section>

      <section className="full-width form-section" aria-labelledby="section-references-title">
        <header className="section-header">
          <p className="section-step">4. References</p>
          <h3 id="section-references-title">Related work and dependencies</h3>
        </header>
        <label className="full-width">
          <span>References</span>
          <textarea
            name="references"
            value={form.references}
            onChange={updateField}
            rows="8"
            placeholder={"One citation per line, for example:\nLastname, F. (2025). Example software title (Version 1.0.0) [Computer software]. https://doi.org/10.0000/example"}
          />
          <small>Use one plain-text citation per line. References are exported to .zenodo.json only; Zenodo does not read references from CITATION.cff.</small>
        </label>
      </section>

      <section className="full-width form-section" aria-labelledby="section-funding-title">
        <header className="section-header">
          <p className="section-step">5. Funding</p>
          <h3 id="section-funding-title">Grant IDs and acknowledgements</h3>
        </header>
        <label className={`full-width ${hasTouchedField('grants') && errors.grants ? 'field-error' : ''}`}>
          <span>Grants</span>
          <textarea
            className={hasTouchedField('grants') && errors.grants ? 'input-error' : ''}
            name="grants"
            value={form.grants}
            onChange={updateField}
            rows="3"
            placeholder="One grant ID per line"
            aria-invalid={Boolean(hasTouchedField('grants') && errors.grants)}
          />
          <div className="grant-suggestions">
            {grantSuggestions.map((grant) => (
              <button
                key={grant.id}
                type="button"
                className="secondary"
                title={grant.note}
                onClick={() => appendGrantSuggestion(grant.id)}
              >
                Add {grant.label}
              </button>
            ))}
            <button type="button" className="secondary" onClick={appendAllGrantSuggestions}>
              Add all suggested grants
            </button>
          </div>
          <ul className="grant-reference-list">
            {grantSuggestions.map((grant) => (
              <li key={`reference-${grant.id}`}>
                <strong>{grant.id}</strong>
                {' '}
                -
                {' '}
                {grant.note}
              </li>
            ))}
          </ul>
          <small>Format: &lt;funder-code&gt;::&lt;grant-number&gt; (e.g., 021nxhr62::2118240)</small>
          {hasTouchedField('grants') && errors.grants ? <small className="error-text">{errors.grants}</small> : null}
        </label>
      </section>
    </form>
  );
}
