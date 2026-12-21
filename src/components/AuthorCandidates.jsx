import { findMatchingAuthorIndex, formatWindow } from '../services/githubImporterAuthorCandidates.js';

const SOURCE_LABELS = {
  'github-contributor': 'GitHub contributor',
  'commit-history': 'Commit history',
  'co-author': 'Co-author trailer',
};

export function ContributorImportOptions({ limit, since, until, onLimitChange, onSinceChange, onUntilChange }) {
  return (
    <fieldset className="contributor-options">
      <legend>GitHub contributor options</legend>
      <label>
        <span>Top GitHub contributors to credit automatically</span>
        <input
          type="number"
          min="0"
          max="50"
          value={limit}
          onChange={(event) => onLimitChange(event.target.value)}
          placeholder="5"
        />
      </label>
      <label>
        <span>Ignore contributions before (optional)</span>
        <input type="date" value={since} max={until || undefined} onChange={(event) => onSinceChange(event.target.value)} />
      </label>
      <label>
        <span>Ignore contributions after (optional)</span>
        <input type="date" value={until} min={since || undefined} onChange={(event) => onUntilChange(event.target.value)} />
      </label>
      <p className="import-note">
        Contributors are credited automatically only when the repository has no CITATION.cff, .zenodo.json,
        or package metadata authors; otherwise they are listed only as candidates for you to check. Review all
        candidates: commit activity is not authorship. Dates filter GitHub commits, not existing citation authors.
        Only the most recent 100 commits (1,000 with a token) in the range are scanned; set an earlier end date
        to check an older period.
      </p>
    </fieldset>
  );
}

export function AuthorCandidates({ candidates, authors, since, until, onToggle, disabled = false }) {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return null;
  }

  const isSelected = (candidate) => findMatchingAuthorIndex(authors, candidate, candidates) !== -1;
  const selectedCount = candidates.filter(isSelected).length;

  return (
    <section className="full-width form-section author-candidates" aria-labelledby="author-candidates-title">
      <header className="section-header">
        <h3 id="author-candidates-title">GitHub author candidates</h3>
        <p className="section-lede">
          {selectedCount} of {candidates.length} selected. Commit counts show activity, not authorship; check
          only the people who should be credited.
          {since || until ? ` Candidates are based on scanned commits ${formatWindow(since, until)}.` : ''}
        </p>
      </header>
      <ul className="candidate-list">
        {candidates.map((candidate) => {
          const checked = isSelected(candidate);
          const name = [candidate.givenNames, candidate.familyNames].filter(Boolean).join(' ')
            || (candidate.login ? `@${candidate.login}` : candidate.orcid);
          return (
            <li key={candidate.id}>
              <label className="candidate-row">
                <input
                  type="checkbox"
                  checked={checked}
                  // Toggling adds/removes author rows, which would shift rows under
                  // a pending ORCID lookup, so it is locked like Remove/reorder.
                  disabled={disabled}
                  onChange={(event) => onToggle(candidate, event.target.checked)}
                />
                <span>
                  <strong>{name}</strong>
                  <small>{candidate.sources.map((source) => SOURCE_LABELS[source] ?? source).join(' + ')}</small>
                  <small>{candidate.reason}</small>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
