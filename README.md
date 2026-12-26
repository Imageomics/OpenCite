# OpenCite

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.22310629.svg)](https://doi.org/10.5281/zenodo.22310629)

OpenCite is a Vite + React single-page app that generates both `CITATION.cff` and `.zenodo.json` from a single metadata form.
It is browser-first (no Node-only runtime assumptions in app code) and part of
the Imageomics ecosystem.

Documentation and contributor workflows align with Imageomics principles of
transparency, accountability, collaboration, and safety.

## Overview

OpenCite helps maintain high-quality, release-ready citation metadata by letting
you:

- Generate `CITATION.cff` and `.zenodo.json` metadata from one form.
- Import metadata from GitHub repositories.
- Validate existing metadata files.
- Compare repository metadata against citation metadata.
- Review metadata health checks and recommendations.

Primary user entry point (deployed application):
https://imageomics.github.io/OpenCite/

The app is built to reduce release-time metadata drift by keeping citation fields consistent across:
- GitHub release tags and notes
- `CITATION.cff`
- `.zenodo.json`

## Supported Metadata Files

OpenCite focuses on:

- `CITATION.cff`
- `.zenodo.json`

These files should remain consistent with repository information, release
version, license, authors, grants, and DOI/references when available.

## Using OpenCite

1. Open the deployed application: https://imageomics.github.io/OpenCite/
2. Enter metadata directly, or import metadata from a GitHub repository.
3. Review generated `CITATION.cff` and `.zenodo.json` outputs.
4. Validate metadata before export.
5. Download generated metadata files (or ZIP export).

### ORCID Search and Affiliation

ORCID suggestions display the name and public affiliations returned by the ORCID API to help distinguish people with similar names. Selecting a suggestion fills the ORCID field without changing the name or affiliation. 

If an author affiliation is empty, you can optionally choose one or more public affiliations from the ORCID record; existing affiliations are never overwritten. Selected affiliations are joined with semicolons in the Zenodo affiliation field. 

For an author who already has an ORCID, use **Suggest affiliations** to look up that record.

#### How it Works

OpenCite ranks up to 100 name matches by affiliation before showing five suggestions. If more matches exist, the search is marked incomplete and requires manual review rather than relying on a truncated result set for automatic assignment. If a possible duplicate author already has an ORCID, it is also offered for manual review, even when the other row has no affiliation or GitHub profile.

Searches use the first given name so records with differing middle initials can appear as suggestions, including records that list the person under public other names. Short first names also search longer names with the same prefix (for example, Matt and Matthew); review these matches manually. The author form flags possible duplicates by name and merges entries with the same valid ORCID when their nonempty details agree. For conflicting details, choose which value to keep for each field before using **Merge authors with matching ORCIDs**.

GitHub import uses name matching to connect discovered contributors to metadata
authors. Initials match a full name only when one side is written as initials:
for example, `J. Smith` can match `John Smith`, but `Jane Smith` does not match
`John Smith`.

During import, OpenCite searches for ORCIDs for named authors who do not already
have one. It fills an ORCID only for a safe exact-name match; a possible
duplicate author, a middle-name variant, or a match found only through a public
other name is left for manual review. If multiple exact-name records exist, a
matching affiliation can disambiguate them. Manual **Suggest ORCID** searches
show suggestions but do not assign an ORCID automatically.

An ORCID linked to a GitHub social account may not be available from public
profile data. OpenCite looks up GitHub social accounts when a GitHub token is
provided; without one, it can only find ORCIDs exposed in the profile data it
can access.

Use **Enable ORCID lookup for imports and suggestions** to disable automatic
and manual ORCID lookups. Turning it off cancels pending lookups but does not
remove ORCIDs already entered.

### Version Tracking

The generated `CITATION.cff` starts with a comment showing the OpenCite version, and the same version appears in the app footer. `.zenodo.json` is unchanged because JSON does not support comments.

Most users should use the deployed application. Local setup is primarily for contributors and development/testing workflows.

## Development Information

OpenCite is a React + Vite frontend. It is browser-first for runtime use, with
Node-based local tooling for development, tests, and metadata checks.

### Development Setup

- [Open OpenCite](https://imageomics.github.io/OpenCite/)
- [Read the Collaborative Distributed Science Guide](https://imageomics.github.io/Collaborative-distributed-science-guide/)

## Run locally

```bash
npm install
npm run dev
```

Open the local URL shown by Vite and fill in the form. You can then:
- Generate `CITATION.cff`
- Generate `.zenodo.json`
- Download both together as a ZIP

### Running Tests and Build Commands

Run these commands from the repository root:

```bash
npm run dev      # Start local dev server
npm run build    # Production build
npm run test     # Node test runner
npm run validate:metadata # Validate root CITATION.cff and .zenodo.json
npm run preview  # Preview production build
```

`.zenodo.json` validation uses the official Zenodraft CLI via a pinned local
dependency. The direct equivalent command is:

```bash
npm exec -- zenodraft metadata validate .zenodo.json
```

During export, OpenCite validates generated `.zenodo.json` metadata. ZIP exports include `METADATA_VALIDATION.txt` for downstream provenance checks and `.github/workflows/validate-zenodo.yaml`, a GitHub Actions workflow that validates `.zenodo.json` with `zenodraft`. Dot-files and dot-folders (`.zenodo.json`, `.github`) may be hidden by file managers; enable "show hidden files" to see them.

### GitHub Pages deployment

The `Deploy GitHub Pages` workflow runs when a GitHub release is published. It
checks out that release's tag, installs dependencies, builds the Vite site, and
publishes `dist` to GitHub Pages so the deployed app matches the released
version. The CI workflow runs tests and metadata validation. In the repository's
**Settings > Pages**, select **GitHub Actions** as the build and deployment
source. This replaces the previous `gh-pages` branch publishing setup; keep
that branch until the first workflow deployment succeeds.

## GitHub Import Workflow

Successful GitHub imports are cached in the current browser tab for 10 minutes.
Use **Refresh from GitHub** to bypass the fresh cache. If GitHub rate-limits a
request, OpenCite can offer a cached import up to one hour old and warns that it
may be outdated. The session cache can contain imported repository metadata but
does not store GitHub tokens; it is separated by repository, token, and import options.

1. Paste a GitHub repository URL into the import field.
2. OpenCite automatically inspects known repository metadata files unless
   disabled by integration options.
  - Metadata file import reads from the repository's default branch (typically
    main).
  - OpenCite does not currently fetch CITATION.cff from a specific branch,
    tag, or commit referenced in the GitHub URL.
3. Supported import sources include:
   - `CITATION.cff`
   - `.zenodo.json`
   - package metadata (for example `package.json`, `pyproject.toml`, `setup.py`,
     `Cargo.toml`, `pom.xml`)
   - GitHub repository/release metadata and contributor data
4. Metadata is merged with precedence rules (release/repository provenance,
   citation/zenodo/package fields, and contributor enrichment) before loading
   the editable form.
   For descriptions, citation, Zenodo, and package metadata take precedence,
   followed by the GitHub About description and then README text.
5. Imported author lists include contributor-based context and are deduplicated.
   GitHub usernames are not written into author name fields. Unnamed contributors
   are identified by `@login` in the candidate panel and import notes. A
   contributor with an ORCID but no name may also appear as an unnamed author
   row; add a name or remove that row before exporting.
   Review the import warnings and author list, and retry with a token if GitHub
   rate limits prevent profile lookup.
6. Review, adjust, and regenerate metadata files before release.

### Choosing which GitHub contributors to credit

GitHub contributor counts measure commit activity, not authorship, so OpenCite treats everyone it finds as a *candidate* and lets you decide:

- Authors listed in `CITATION.cff`, `.zenodo.json`, or package metadata are kept in their original order, regardless of the date range.
- When those files list authors other GitHub contributors are never added automatically; they appear as unchecked candidates for review.
- When no metadata authors are found, the top 5 eligible contributors by all-time commit count are added to the author list as a fallback.
  Change this with **Top GitHub contributors to credit automatically** (0-50). Automated accounts never use a slot; co-authors are candidates for review.
- Other discovered contributors, plus human names found only in recent commit history (up to 100 commits without a token and 1,000 with one), appear in the **GitHub author candidates** panel.
  Each row says why the person was surfaced (commit count, last commit, or source) and has a checkbox that adds or removes them from the author list.
- For repositories that inherited history from another project, set an **Ignore contributions before** date.
  Set **Ignore contributions after** to stop at a point in time, such as a release.
  Use both fields to select a range.

  Only contributors with commits in the selected range appear in the candidate panel.
  Existing metadata authors remain credited even when they are not found in that range.
  Import notes list any metadata authors with no scanned commits in the range, and any GitHub contributors found who are not in the metadata files.
  GitHub contributor counts are all-time, so the importer checks the selected range against the scanned commit window.
  It may miss eligible authors beyond that window or authors whose names cannot be matched.
  The scan starts with the most recent commits in the range; set an earlier end date to inspect an older period.
  Review warnings and add missing authors manually.

  The importer does not use GitHub fork metadata to decide whether inherited history belongs to the repository.
  A repository's parent or source may not identify the point where independent development began, so dates provide a more explicit range.

- GitHub profiles are looked up to obtain a human display name and optional profile details such as an affiliation or ORCID.
  When a profile has no human display name, a name from a scanned commit can be used instead.
  The profile lookup is limited to 25 candidates without a token and 70 with one.
  Add a token for more profile lookups.
  Name matching is heuristic; review names, possible duplicates, and details before exporting.

## Validation Behavior

OpenCite validates metadata at multiple stages:

- Form-level validation before export.
- Blocked exports focus the validation message so missing or invalid fields are easy to find.
- Duplicate author rows block export. Duplicate ORCIDs are detected even when one
  is written as an ORCID URL and the other as a bare ID. Duplicate names also
  block export unless both rows have distinct valid ORCIDs.
- An author row with an ORCID or affiliation but no name blocks export; add a
  name or remove the row rather than silently losing it from generated files.
- `CITATION.cff` and `.zenodo.json` content validation.
- Comparison checks between repository/GitHub metadata and citation metadata.
- Health checks that compare imported metadata with available repository/archive
  signals, including version, repository URL, license, authors, ORCID, DOI,
  and release information.
- Missing repository/archive information may produce warnings instead of
  failures.
- Author, grant, and reference metadata checks where applicable.
- Repository-level validation via `npm run validate:metadata` for root
  `CITATION.cff` and `.zenodo.json`.
  - `CITATION.cff` uses in-repo citation validation logic.
  - `.zenodo.json` uses the official Zenodraft validator.

## Metadata Rules

- Version values should match your planned GitHub release tag, except for an optional leading `v`.
- Grant IDs must use `<funder-code>::<grant-number>`.
- Publication date should be a real `YYYY-MM-DD` date.
- ORCID values are validated when provided.
- Author rows need a name to export; duplicate author names or ORCIDs are
  rejected, except that distinct valid ORCIDs can identify different people
  with the same name.
- References are plain-text citations, one per line. They are exported to `.zenodo.json` only; Zenodo does not read `CITATION.cff` references.

## Semantic Versioning

OpenCite follows [Semantic Versioning](https://semver.org/) (`MAJOR.MINOR.PATCH`).

- `MAJOR`: breaking or incompatible changes
- `MINOR`: backward-compatible features
- `PATCH`: backward-compatible bug fixes

Enter the exact GitHub tag separately when it differs from the metadata version.

## Release Workflow

When preparing a release:

1. Create the GitHub release and include meaningful release notes.
2. Ensure the release tag matches the version used in OpenCite.
3. Update `CITATION.cff` fields as needed:
	- `version`
	- `date-released`
	- release identifiers/URLs
4. Update `.zenodo.json` metadata when applicable.
5. Verify release metadata is consistent across GitHub, `CITATION.cff`, and `.zenodo.json`.

OpenCite includes the GitHub release URL in `CITATION.cff` when a version and repository URL are present. The release tag defaults to `v` plus the version, and can be edited to match the exact GitHub tag. If the tag and version differ (ignoring a leading `v`), the form displays a warning; the citation keeps the version and uses the tag for GitHub release links. A commit URL (`<repo-url>/commit/<commit-hash>`) is included when a valid release commit hash is available, with an `# Update on release` reminder. GitHub import fills in the exact tag and hash when the latest release tag matches the version.

Changing the version updates the default tag and clears the commit hash; a manually edited tag is preserved and checked against the new version. Changing the repository resets the tag to the version-based default and clears the hash. Changing the tag clears the hash.

Generated `CITATION.cff` files start with a `# Generated with OpenCite (https://imageomics.github.io/OpenCite/) version <x.y.z>` comment. `.zenodo.json` is unchanged because JSON does not support comments.

## Grants Autofill

The Grants field includes one-click suggestions for:
- `021nxhr62::2118240` (Imageomics NSF grant)
- `021nxhr62::2330423` (ABC NSF grant; NSERC updates may be manual)

Suggestions can be added individually or all at once, and duplicate values are ignored.

## Project Structure

- `src/App.jsx`: main app orchestration and export flow
- `src/components/MetadataForm.jsx`: form UI and field interactions
- `src/validation/validation.js`: input validation and normalization
- `src/metadata/normalizeMetadata.js`: canonical metadata shaping
- `src/services/citation.js`: `CITATION.cff` serialization
- `src/services/zenodo.js`: `.zenodo.json` serialization
- `src/services/githubImporter.js`: GitHub import pipeline

## Repository Readiness Checklist

This checklist is based on the Imageomics Collaborative Distributed Science Guide repository recommendations.

- [x] `README.md` with project overview, usage, release workflow, and citation guidance.
- [x] `AGENTS.md` with code-agent project context and workflow constraints.
- [x] `.gitignore` present.
- [x] machine-readable dependency lockfile (`package-lock.json`) present.
- [x] `CONTRIBUTING.md` present and linked from README.
- [x] `LICENSE` file present in repository root.
- [x] root-level `CITATION.cff` committed for GitHub citation panel.
- [x] root-level `.zenodo.json` committed for release metadata tracking.
- [x] `CODE_OF_CONDUCT.md` present.
- [x] `SECURITY.md` present.
- [x] CI workflow present for pull requests (`.github/workflows/ci.yml`).

Before initial public release, make sure the unchecked items are completed.

## Contributing

Contributions are welcome for this repository.

See `CONTRIBUTING.md` for project-specific contribution workflow details.

1. Open an issue (or comment on an existing one) describing the change.
2. Create a branch for your work.
3. Keep changes focused on the requested feature or bug fix.
4. Run checks before opening a PR:
	- `npm run test`
	- `npm run build`
5. Open a pull request with:
	- a clear summary of what changed
	- why the change is needed
	- any screenshots or notes for UI changes

### Contribution Scope Guidelines

- Avoid unrelated refactors or broad formatting-only edits.
- Preserve export behavior for `CITATION.cff` and `.zenodo.json` unless the change explicitly targets that behavior.
- Keep public service APIs stable, especially under `src/services/`.
- Prefer updating existing documentation sections instead of creating duplicate docs.

## Learn More

- [Software citation practices (FORCE11 principles)](https://force11.org/info/software-citation-principles/)
- [GitHub release workflow](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)
- [Zenodo GitHub integration guide](https://help.zenodo.org/docs/github/)
- [Citation File Format schema guide](https://github.com/citation-file-format/citation-file-format/blob/main/schema-guide.md)
- [Imageomics Repository Guide](https://imageomics.github.io/Collaborative-distributed-science-guide/wiki-guide/GitHub-Repo-Guide/)
- [Imageomics GitHub + PyPI + Zenodo Integration](https://imageomics.github.io/Collaborative-distributed-science-guide/wiki-guide/GitHub-PyPI-Zenodo-Integration/)
- [Downstream Verification Checklist](DOWNSTREAM_VERIFICATION_CHECKLIST.md)

## Known Issues

### .zenodo.json download filename issue

- The generated Zenodo metadata file should download with the exact filename:
  `.zenodo.json`.
- Some browser/file picker flows may remove the leading period during save.
- OpenCite uses a direct browser download path for `.zenodo.json` exports to
  preserve the canonical filename where supported.
- Verify saved filenames in your browser environment when preparing releases.

### Citation Health limitations

- Health checks were improved to reduce false positives, but some checks remain
  heuristic because repositories do not always include complete citation
  metadata.
- DOI checks depend on available Zenodo/archive signals.
- Author consistency checks may differ between citation authors and repository
  contributors because they represent different concepts.

### Metadata provenance limitations

- Health and comparison results are based on merged metadata.
- Field-level source tracking/provenance is not currently exposed in the UI.

### Citation format limitations

- `CITATION.cff` parsing supports common structures but does not fully model
  every advanced CFF feature.
- `preferred-citation` handling remains limited.

## Community and Security

- [Contributing Guide](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security Policy](SECURITY.md)

## Funding and acknowledgements

This work was supported by both the [Imageomics Institute](https://imageomics.org/) and the [AI and Biodiversity Change (ABC) Global Center](http://abcresearchcenter.org/). The Imageomics Institute is funded by the U.S. National Science Foundation's Harnessing the Data Revolution (HDR) program under [Award #2118240](https://www.nsf.gov/awardsearch/showAward?AWD_ID=2118240) (Imageomics: A New Frontier of Biological Information Powered by Knowledge-Guided Machine Learning). The ABC Global Center is funded by the U.S. National Science Foundation under [Award No. 2330423](https://www.nsf.gov/awardsearch/showAward?AWD_ID=2330423&HistoricalAwards=false) and Natural Sciences and Engineering Research Council of Canada under [Award No. 585136](https://www.nserc-crsng.gc.ca/ase-oro/Details-Detailles_eng.asp?id=782440). This work draws on research supported by the Social Sciences and Humanities Research Council. Any opinions, findings and conclusions or recommendations expressed in this material are those of the author(s) and do not necessarily reflect the views of the National Science Foundation, Natural Sciences and Engineering Research Council of Canada, or Social Sciences and Humanities Research Council.

## Contributors

Isabella Lo and Elizabeth Campolongo.
