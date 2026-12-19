import { useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import { MetadataForm } from './components/MetadataForm.jsx';
import { AuthorCandidates, ContributorImportOptions } from './components/AuthorCandidates.jsx';
import { findMatchingAuthorIndex } from './services/githubImporterAuthorCandidates.js';
import { normalizeMetadata } from './metadata/normalizeMetadata.js';
import { getDefaultReleaseTag } from './metadata/releaseTag.js';
import { updateMetadataField } from './metadata/updateMetadataField.js';
import { importCachedGithubMetadata } from './services/githubImportCache.js';
import { importGithubMetadata } from './services/githubImporter.js';
import { createOrcidLookupController } from './services/orcidSearch.js';
import { APP_VERSION } from './services/appVersion.js';
import { toCitationCff } from './services/citation.js';
import { validateCitationCffText } from './services/citationValidation.js';
import { toZenodoJson } from './services/zenodo.js';
import { validateZenodoJsonText } from './services/zenodoValidation.js';
import { ZENODO_WORKFLOW_CONTENT, ZENODO_WORKFLOW_PATH } from './services/zenodoWorkflow.js';
import { removeAuthorTouchedFields, reorderAuthorTouchedFields } from './utils/authorTouchedFields.js';
import { hasMeaningfulMetadataValues, normalizeFormInput, validateMetadata } from './validation/validation.js';
import { findPossibleAuthorDuplicates, mergeAuthorsByOrcid, remapAuthorSuggestions, remapAuthorTouchedFields } from './utils/authorDuplicates.js';
import { normalizeOrcid } from './utils/orcid.js';

const CITATION_FILENAME = 'CITATION.cff';
const ZENODO_FILENAME = '.zenodo.json';
function createAuthorId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  return `author-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function createAuthor() {
  return { id: createAuthorId(), givenNames: '', familyNames: '', orcid: '', affiliation: '' };
}

const initialForm = {
  title: '',
  authors: [createAuthor()],
  license: '',
  keywords: '',
  typeOfWork: 'software',
  customTypeOfWork: '',
  version: '0.1.0',
  publicationDate: '',
  repositoryCode: '',
  releaseTag: 'v0.1.0',
  releaseCommit: '',
  doi: '',
  abstract: '',
  references: '',
  grants: '',
};

const typeOptions = [
  { value: 'article', label: 'Article' },
  { value: 'dataset', label: 'Dataset' },
  { value: 'software', label: 'Software' },
  { value: 'other', label: 'Other' },
];

const licenseOptions = [
  'MIT',
  'CC0-1.0',
  'CC-BY-4.0',
  'Apache-2.0',
  'BSD-3-Clause',
  'GPL-3.0-only',
];

const grantSuggestions = [
  {
    id: '021nxhr62::2118240',
    label: 'Imageomics NSF grant',
    note: 'Imageomics program grant (NSF funder code 021nxhr62).',
  },
  {
    id: '021nxhr62::2330423',
    label: 'ABC NSF grant',
    note: 'ABC NSF grant; NSERC portion requires manual update when applicable.',
  },
];

const REQUIRED_FIELD_LABELS = {
  title: 'Title',
  authors: 'Authors',
  license: 'License',
  typeOfWork: 'Type',
  version: 'Version',
  publicationDate: 'Publication date',
  grants: 'Grants',
};

const PIPELINE_STEPS = [
  'Import',
  'Review Metadata',
  'Validate',
  'Export Citation Files',
];

const WARNING_MESSAGE_MAX_LENGTH = 180;
const INCOMPLETE_ORCID_SEARCH = 'Not all ORCID results could be checked. Refine the name and review suggestions manually.';

function authorMergeNoticeText(mergedCount) {
  return mergedCount
    ? `Merged ${mergedCount} duplicate author ${mergedCount === 1 ? 'entry' : 'entries'} with the same ORCID.`
    : '';
}

function truncateMessage(message, maxLength = WARNING_MESSAGE_MAX_LENGTH) {
  const normalized = String(message ?? '').replace(/\s+/g, ' ').trim();

  if (normalized.length <= maxLength) {
    return normalized;
  }

  return `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

function formatWarningCode(code) {
  const value = String(code ?? '').trim();
  if (!value) {
    return 'Warning';
  }

  return value
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

// File validation warnings from importer are displayed in Citation Health Scan Summary,
// so they are kept out of the general "Import warnings" list.
const FILE_VALIDATION_WARNING_CODES = new Set([
  'citation-file-invalid',
  'citation-file-warning',
  'citation-file-skipped',
  'zenodo-file-invalid',
  'zenodo-file-warning',
  'zenodo-file-skipped',
]);

const WARNING_SOURCE_FILES = {
  citation: 'CITATION.cff',
  zenodo: '.zenodo.json',
};

const FILE_SKIPPED_NOTES = {
  'citation-file-skipped': 'Only authors were imported from this file; other fields came from the repository.',
  'zenodo-file-skipped': 'No fields were imported from this file; metadata came from the repository instead.',
};

function isFileValidationWarning(warning) {
  return FILE_VALIDATION_WARNING_CODES.has(String(warning?.code ?? ''));
}

// Notes shown under file validation line. "*-file-invalid" is omitted because the
// file line already lists the validation errors.
function buildFileValidationNotes(warnings) {
  const notes = {};
  for (const warning of warnings || []) {
    const code = String(warning?.code ?? '');
    const file = WARNING_SOURCE_FILES[warning?.source];
    if (!file || !isFileValidationWarning(warning) || code.endsWith('-file-invalid')) {
      continue;
    }
    let text = FILE_SKIPPED_NOTES[code];
    if (!text) {
      const message = String(warning?.message ?? '');
      const prefix = `${warning?.path || file}: `;
      text = message.startsWith(prefix) ? message.slice(prefix.length) : message;
    }
    if (text) {
      notes[file] = [...(notes[file] || []), text];
    }
  }
  return notes;
}

function formatWarningList(warnings) {
  const groups = new Map();

  for (const warning of warnings) {
    const code = String(warning?.code ?? 'warning');
    const shortMessage = truncateMessage(warning?.message ?? 'Warning');
    const group = groups.get(code) ?? {
      code,
      total: 0,
      messages: new Map(),
    };

    group.total += 1;
    group.messages.set(shortMessage, (group.messages.get(shortMessage) ?? 0) + 1);
    groups.set(code, group);
  }

  return [...groups.values()].map((group) => {
    const messageParts = [...group.messages.entries()].map(([message, count]) =>
      count > 1 ? `${message} (${count}x)` : message,
    );

    if (group.total === 1 && messageParts.length === 1) {
      return messageParts[0];
    }

    return `${formatWarningCode(group.code)} (${group.total}): ${messageParts.join(' | ')}`;
  });
}

function formatReviewStatus(value) {
  const status = String(value ?? '').toLowerCase();

  if (status === 'correct') return 'Correct';
  if (status === 'missing') return 'Missing';
  if (status === 'outdated') return 'Outdated';
  if (status === 'invalid') return 'Invalid';
  return 'Review';
}

function formatReviewAction(value) {
  const action = String(value ?? '').trim();

  if (action === 'keep-file') return 'Keep file';
  if (action === 'update-field') return 'Update field';
  if (action === 'generate-file') return 'Generate file';
  if (action === 'regenerate-file') return 'Regenerate file';
  return 'Review';
}

function formatHealthStatus(value) {
  const status = String(value ?? '').toLowerCase();
  if (status === 'pass') return 'PASS';
  if (status === 'warning') return 'WARNING';
  if (status === 'error') return 'ERROR';
  return 'CHECK';
}

function healthBadgeClass(value) {
  const status = String(value ?? '').toLowerCase();
  if (status === 'pass') return 'health-badge health-badge-pass';
  if (status === 'warning') return 'health-badge health-badge-warning';
  if (status === 'error') return 'health-badge health-badge-error';
  return 'health-badge';
}

function formatComparisonStatus(value) {
  const status = String(value ?? '').toLowerCase();
  if (status === 'identical') return 'IDENTICAL';
  if (status === 'different') return 'DIFFERENT';
  if (status === 'missing') return 'MISSING';
  if (status === 'cannot determine') return 'CANNOT DETERMINE';
  return 'UNKNOWN';
}

function comparisonStatusClass(value) {
  const status = String(value ?? '').toLowerCase().replace(/\s+/g, '-');
  return `comparison-status comparison-status-${status}`;
}

const COMPARISON_FIELD_LABELS = {
  orcid: 'ORCID',
  doi: 'DOI',
  'repository-code': 'Repository URL',
};

function formatComparisonFieldLabel(field) {
  const raw = String(field ?? '');
  if (COMPARISON_FIELD_LABELS[raw]) {
    return COMPARISON_FIELD_LABELS[raw];
  }
  const text = raw.replace(/[_-]/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function buildImportReviewSummary(importStatus) {
  // Counts are taken per displayed card and broken down by source (metadata file checks, other
  // health checks, field comparisons), so every number in the summary links to exactly the items
  // it counts.
  const breakdown = {
    pass: { files: 0, health: 0, comparison: 0 },
    warning: { files: 0, health: 0, comparison: 0 },
    error: { files: 0, health: 0, comparison: 0 },
  };

  for (const check of importStatus.healthScan || []) {
    const status = String(check?.status ?? '').toLowerCase();
    if (breakdown[status]) {
      breakdown[status][isMetadataFileCheck(check) ? 'files' : 'health'] += 1;
    }
  }

  for (const comparison of importStatus.comparisons || []) {
    breakdown[comparison.status === 'identical' ? 'pass' : 'warning'].comparison += 1;
  }

  const total = (counts) => counts.files + counts.health + counts.comparison;
  return {
    passCount: total(breakdown.pass),
    warningCount: total(breakdown.warning),
    errorCount: total(breakdown.error),
    breakdown,
  };
}

function stripLeadingFileName(message, file) {
  // Review messages repeat the file name ("CITATION.cff exists ..."); the line already shows it.
  const text = String(message ?? '');
  const prefix = file ? `${file} ` : '';
  return prefix && text.startsWith(prefix) ? text.slice(prefix.length) : text;
}

const COMPARISON_FILE_GROUPS = [
  { file: 'CITATION.cff', label: 'Citation File', id: 'comparison-citation-file' },
  { file: '.zenodo.json', label: 'Zenodo JSON', id: 'comparison-zenodo-json' },
];

function isMetadataFileCheck(check) {
  return /CITATION\.cff|\.zenodo\.json/.test(String(check?.title ?? ''));
}

function formatValidationSummary(errors) {
  return Object.entries(errors)
    .map(([key, value]) => {
      if (key === 'authorOrcid' && value && typeof value === 'object') {
        const firstEntry = Object.values(value)[0];
        return firstEntry ? `Author ORCID: ${firstEntry}` : 'Author ORCID: fix the highlighted ORCID fields.';
      }

      if (key === 'authors') {
        return value;
      }

      if (REQUIRED_FIELD_LABELS[key]) {
        return `${REQUIRED_FIELD_LABELS[key]}: ${value}`;
      }

      return value;
    })
    .filter(Boolean);
}

function getValidationMissingFields(errors) {
  const fields = [];

  if (errors.title) fields.push('Title');
  if (errors.authors) fields.push('Authors');
  if (errors.license) fields.push('License');
  if (errors.typeOfWork) fields.push('Type');
  if (errors.version) fields.push('Version');
  if (errors.publicationDate) fields.push('Publication date');
  if (errors.grants) fields.push('Grants');

  if (errors.authorOrcid && typeof errors.authorOrcid === 'object') {
    fields.push('Author ORCID');
  }

  return fields;
}

function createBlankAuthor() {
  return { givenNames: '', familyNames: '', orcid: '', affiliation: '' };
}

function metadataToForm(metadata, candidates = []) {
  return {
    title: String(metadata.title ?? ''),
    authors:
      Array.isArray(metadata.authors) && metadata.authors.length > 0
        ? metadata.authors.map((author) => {
            const matchingCandidates = candidates.filter((candidate) => (
              findMatchingAuthorIndex([author], candidate, candidates) !== -1
            ));
            return {
              givenNames: String(author.givenNames ?? ''),
              familyNames: String(author.familyNames ?? ''),
              orcid: String(author.orcid ?? ''),
              affiliation: String(author.affiliation ?? ''),
              githubLogin: matchingCandidates.length === 1 ? matchingCandidates[0].login ?? '' : '',
            };
          })
        : [createBlankAuthor()],
    license: String(metadata.license ?? ''),
    keywords: Array.isArray(metadata.keywords) ? metadata.keywords.join(', ') : '',
    typeOfWork: String(metadata.typeOfWork ?? 'software'),
    customTypeOfWork: String(metadata.customTypeOfWork ?? ''),
    version: String(metadata.version ?? ''),
    publicationDate: String(metadata.publicationDate ?? ''),
    repositoryCode: String(metadata.repositoryCode ?? ''),
    releaseTag: String(metadata.releaseTag ?? '') || getDefaultReleaseTag(metadata.version),
    releaseCommit: String(metadata.releaseCommit ?? ''),
    doi: String(metadata.doi ?? ''),
    abstract: String(metadata.abstract ?? ''),
    references: Array.isArray(metadata.references) ? metadata.references.join('\n') : '',
    grants: Array.isArray(metadata.grants) ? metadata.grants.join('\n') : '',
  };
}

function downloadFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  setTimeout(() => {
    anchor.remove();
    URL.revokeObjectURL(url);
  }, 1500);
}

function confirmMissingZenodoReferences(zenodoText) {
  let references = [];
  try {
    const parsed = JSON.parse(String(zenodoText ?? ''));
    references = Array.isArray(parsed?.references) ? parsed.references : [];
  } catch {
    references = [];
  }

  if (references.length > 0) {
    return true;
  }

  const message = '.zenodo.json currently has no references. Continue export anyway?';

  if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
    return window.confirm(message);
  }

  return true;
}

function canUseNativeFilePicker() {
  return typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';
}

async function createMetadataZipBlob(citationPreview, zenodoPreview, validationReport) {
  const zip = new JSZip();
  zip.file(CITATION_FILENAME, citationPreview);
  zip.file(ZENODO_FILENAME, zenodoPreview);
  zip.file('METADATA_VALIDATION.txt', validationReport);
  zip.file(ZENODO_WORKFLOW_PATH, ZENODO_WORKFLOW_CONTENT);

  return zip.generateAsync({ type: 'blob' });
}

async function saveFileWithPicker(filename, content, mimeType, pickerTypes = []) {
  if (canUseNativeFilePicker()) {
    try {
      const fileHandle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: pickerTypes,
      });
      const writable = await fileHandle.createWritable();
      const data = content instanceof Blob ? content : new Blob([content], { type: mimeType });
      await writable.write(data);
      await writable.close();
      return true;
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        return false;
      }
    }
  }

  downloadFile(filename, content, mimeType);
  return true;
}

export default function App() {
  const [activePage, setActivePage] = useState('generator');
  const [form, setForm] = useState(initialForm);
  const [githubUrl, setGithubUrl] = useState('');
  const [githubToken, setGithubToken] = useState('');
  const [contributorLimit, setContributorLimit] = useState('');
  const [contributorSince, setContributorSince] = useState('');
  const [contributorUntil, setContributorUntil] = useState('');
  const [authorCandidates, setAuthorCandidates] = useState([]);
  const [candidateCutoff, setCandidateCutoff] = useState({ since: '', until: '' });
  const [importStatus, setImportStatus] = useState({ loading: false, warnings: [], errors: [], review: null, healthScan: [], comparisons: [] });
  const [isZipping, setIsZipping] = useState(false);
  const [isDownloadingCitation, setIsDownloadingCitation] = useState(false);
  const [isDownloadingZenodo, setIsDownloadingZenodo] = useState(false);
  const [previewType, setPreviewType] = useState('citation');
  const [copyState, setCopyState] = useState('idle');
  const [orcidSuggestions, setOrcidSuggestions] = useState({});
  const [orcidAffiliations, setOrcidAffiliations] = useState({});
  const [affiliationLookupStatus, setAffiliationLookupStatus] = useState({});
  const [orcidLookupEnabled, setOrcidLookupEnabled] = useState(true);
  const [authorMergeNotice, setAuthorMergeNotice] = useState('');
  const [exportNotice, setExportNotice] = useState({ kind: '', message: '', details: [] });
  const [touchedFields, setTouchedFields] = useState({});
  const [showValidationErrors, setShowValidationErrors] = useState(false);
  const [theme, setTheme] = useState(() => {
    if (typeof window === 'undefined') {
      return 'dark';
    }

    const savedTheme = window.localStorage.getItem('opencite-theme');
    if (savedTheme === 'light' || savedTheme === 'dark') {
      return savedTheme;
    }

    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  });
  const importRequestIdRef = useRef(0);
  const orcidLookupRef = useRef(null);
  if (!orcidLookupRef.current) {
    orcidLookupRef.current = createOrcidLookupController();
  }
  const metadataFormRef = useRef(null);
  const exportNoticeRef = useRef(null);
  const shouldFocusMetadataFormRef = useRef(false);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    window.localStorage.setItem('opencite-theme', theme);
  }, [theme]);

  useEffect(() => {
    if (activePage !== 'generator' || !shouldFocusMetadataFormRef.current) {
      return;
    }

    shouldFocusMetadataFormRef.current = false;
    const target = metadataFormRef.current;
    if (!target) {
      return;
    }

    target.focus({ preventScroll: true });
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [activePage]);

  useEffect(() => {
    if (exportNotice.kind !== 'validation') {
      return;
    }

    const target = exportNoticeRef.current;
    if (target) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start' });
    }
  }, [exportNotice]);

  function toggleTheme() {
    setTheme((current) => (current === 'light' ? 'dark' : 'light'));
  }
  const normalizedForm = useMemo(() => normalizeFormInput(form), [form]);
  const normalizedMetadata = useMemo(() => normalizeMetadata(normalizedForm), [normalizedForm]);
  const validationErrors = useMemo(() => validateMetadata(normalizedForm, typeOptions), [normalizedForm]);
  const warningDisplayList = useMemo(
    () => formatWarningList(importStatus.warnings.filter((warning) => !isFileValidationWarning(warning))),
    [importStatus.warnings],
  );
  const fileValidationNotes = useMemo(
    () => buildFileValidationNotes(importStatus.warnings),
    [importStatus.warnings],
  );
  const healthPassChecks = useMemo(
    () => importStatus.healthScan.filter((check) => !isMetadataFileCheck(check) && String(check?.status ?? '').toLowerCase() === 'pass'),
    [importStatus.healthScan],
  );
  const healthWarningChecks = useMemo(
    () => importStatus.healthScan.filter((check) => !isMetadataFileCheck(check) && String(check?.status ?? '').toLowerCase() === 'warning'),
    [importStatus.healthScan],
  );
  const healthErrorChecks = useMemo(
    () => importStatus.healthScan.filter((check) => !isMetadataFileCheck(check) && String(check?.status ?? '').toLowerCase() === 'error'),
    [importStatus.healthScan],
  );
  const metadataFileChecks = useMemo(
    () => importStatus.healthScan.filter(isMetadataFileCheck),
    [importStatus.healthScan],
  );
  const importReviewSummary = useMemo(
    () => buildImportReviewSummary(importStatus),
    [importStatus],
  );
  const orcidActionsDisabled = importStatus.loading
    || Object.values(orcidSuggestions).some((suggestion) => suggestion?.loading)
    || Object.values(affiliationLookupStatus).some((status) => status?.loading);
  const fileStateFindings = useMemo(
    () => (Array.isArray(importStatus.review?.findings)
      ? importStatus.review.findings.filter((finding) => finding.category === 'file-state' || finding.category === 'schema')
      : []),
    [importStatus.review],
  );
  // Generator page pointers for missing or invalid metadata files.
  const fileProblemNotices = useMemo(
    () => fileStateFindings
      .filter((finding) => (finding.status === 'missing' || finding.status === 'invalid') && finding.file)
      .map((finding) => `${finding.file} is ${finding.status}`),
    [fileStateFindings],
  );
  // Heading suffix for "File and schema validation": problems first, otherwise the all-clear message.
  const fileValidationStatus = useMemo(() => {
    const countByStatus = (status) => fileStateFindings.filter((finding) => finding.status === status).length;
    const missing = countByStatus('missing');
    const invalid = countByStatus('invalid');
    const problems = [];
    if (missing > 0) {
      problems.push(missing === 1 ? 'Missing File' : 'Missing Files');
    }
    if (invalid > 0) {
      problems.push(invalid === 1 ? 'Invalid File' : 'Invalid Files');
    }
    if (problems.length > 0) {
      return problems.join('; ');
    }
    return importStatus.review?.recommendations?.canKeepCurrentFiles
      ? 'Metadata is already consistent with repository state.'
      : '';
  }, [fileStateFindings, importStatus.review]);
  const comparisonSections = useMemo(() => {
    const comparisons = importStatus.comparisons || [];
    const knownFiles = new Set(COMPARISON_FILE_GROUPS.map((group) => group.file));
    const fileGroups = [
      ...COMPARISON_FILE_GROUPS,
      { file: 'other', label: 'Other', id: 'comparison-other' },
    ];
    const belongsTo = (item, group) => (group.file === 'other' ? !knownFiles.has(item.file) : item.file === group.file);

    return [
      { key: 'review', id: 'comparison-review-section', title: 'Needs review', matches: (item) => item.status !== 'identical' },
      { key: 'identical', id: 'comparison-identical-section', title: 'Identical', matches: (item) => item.status === 'identical' },
    ].map((section) => {
      const sectionItems = comparisons.filter(section.matches);
      const groups = fileGroups
        .map((group) => ({
          ...group,
          id: `${group.id}-${section.key}`,
          items: sectionItems.filter((item) => belongsTo(item, group)),
        }))
        .filter((group) => group.items.length > 0);
      return { ...section, count: sectionItems.length, groups };
    }).filter((section) => section.count > 0);
  }, [importStatus.comparisons]);
  // Per-file jump target: the file's "Needs review" group if it has differences, otherwise its "Identical" group.
  const comparisonFileTargets = useMemo(() => {
    const targets = {};
    for (const section of comparisonSections) {
      for (const group of section.groups) {
        if (!targets[group.file]) {
          targets[group.file] = group.id;
        }
      }
    }
    return targets;
  }, [comparisonSections]);

  const citationPreview = useMemo(() => toCitationCff(normalizedMetadata), [normalizedMetadata]);
  const zenodoPreview = useMemo(() => toZenodoJson(normalizedMetadata), [normalizedMetadata]);
  const citationValidation = useMemo(
    () => validateCitationCffText(citationPreview),
    [citationPreview],
  );
  const zenodoValidation = useMemo(
    () => validateZenodoJsonText(zenodoPreview),
    [zenodoPreview],
  );

  const metadataValidationReport = useMemo(
    () => [citationValidation.report, '', zenodoValidation.report].join('\n'),
    [citationValidation.report, zenodoValidation.report],
  );

  const hasMetadataCore = Boolean(
    normalizedForm.title.trim()
    || normalizedForm.authors.some((author) => author.givenNames || author.familyNames),
  );
  const hasValidationErrors = Object.keys(validationErrors).length > 0
    || !citationValidation.isValid
    || !zenodoValidation.isValid;
  const currentPipelineStep = useMemo(() => {
    if (!normalizedForm.repositoryCode.trim()) {
      return 1;
    }

    if (!hasMetadataCore) {
      return 2;
    }

    if (hasValidationErrors) {
      return 3;
    }

    return 4;
  }, [normalizedForm.repositoryCode, hasMetadataCore, hasValidationErrors]);

  function showValidationNotice(errors) {
    setShowValidationErrors(true);
    const details = formatValidationSummary(errors);
    const missingFields = getValidationMissingFields(errors);
    setExportNotice({
      kind: 'validation',
      message: missingFields.length > 0
        ? `Missing or invalid fields: ${missingFields.join(', ')}.`
        : 'Some required values are missing or invalid. Review the highlighted fields below.',
      details: details.length > 0 ? details : ['Review the highlighted fields below.'],
    });
  }

  function clearExportNotice() {
    setExportNotice({ kind: '', message: '', details: [] });
  }

  function jumpToSection(sectionId) {
    if (typeof document === 'undefined') {
      return;
    }
    const target = document.getElementById(sectionId);
    if (!target) {
      return;
    }
    const collapsed = target.closest('details');
    if (collapsed) {
      collapsed.open = true;
    }
    target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderJumpLabel(label, sectionId, isAvailable) {
    if (!isAvailable) {
      return label;
    }
    return (
      <button type="button" className="jump-link" onClick={() => jumpToSection(sectionId)}>
        {label}
      </button>
    );
  }

  function renderCountBreakdown(counts, healthSectionId, comparisonSectionId) {
    const parts = [
      { key: 'files', count: counts.files, label: 'validation', sectionId: '' },
      { key: 'health', count: counts.health, label: 'health', sectionId: healthSectionId },
      { key: 'comparison', count: counts.comparison, label: 'comparison', sectionId: comparisonSectionId },
    ].filter((part) => part.count > 0);

    if (parts.length === 0) {
      return '0';
    }

    return parts.map((part, index) => (
      <span key={part.key}>
        {index > 0 ? ', ' : ''}
        {renderJumpLabel(`${part.count} ${part.label}`, part.sectionId, Boolean(part.sectionId))}
      </span>
    ));
  }

  function openReviewedMetadataInGenerator() {
    shouldFocusMetadataFormRef.current = true;
    setActivePage('generator');
  }

  function renderHealthCheckCard(check, key) {
    return (
      <li key={key} className="health-item">
        <div className="health-item-header">
          <span className={healthBadgeClass(check.status)}>{formatHealthStatus(check.status)}</span>
          <strong>{check.title}</strong>
        </div>
        <p className="health-item-description">{check.description}</p>
        {check.recommendation ? (
          <p className="health-item-recommendation">
            <span>Recommendation:</span> {check.recommendation}
          </p>
        ) : null}
      </li>
    );
  }

  async function downloadCitationFile() {
    downloadFile(CITATION_FILENAME, citationPreview, 'text/yaml;charset=utf-8');
  }

  async function downloadZenodoFile() {
    // Use direct download to preserve the exact leading-dot filename `.zenodo.json`.
    downloadFile(ZENODO_FILENAME, zenodoPreview, 'application/json;charset=utf-8');
  }

  function updateField(event) {
    const { name, value } = event.target;
    setTouchedFields((current) => ({ ...current, [name]: true }));
    setForm((current) => updateMetadataField(current, name, value));
  }

  function appendGrantSuggestion(grantId) {
    const normalizedGrantId = String(grantId ?? '').trim();
    if (!normalizedGrantId) {
      return;
    }

    setForm((current) => {
      const existing = String(current.grants ?? '')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);

      if (existing.includes(normalizedGrantId)) {
        return current;
      }

      return {
        ...current,
        grants: [...existing, normalizedGrantId].join('\n'),
      };
    });
  }

  function appendAllGrantSuggestions() {
    setForm((current) => {
      const existing = new Set(
        String(current.grants ?? '')
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean),
      );

      for (const suggestion of grantSuggestions) {
        existing.add(suggestion.id);
      }

      return {
        ...current,
        grants: [...existing].join('\n'),
      };
    });
  }

  function updateAuthorField(index, field, value) {
    setTouchedFields((current) => ({
      ...current,
      authors: true,
      [`authors.${index}.${field}`]: true,
    }));
    setForm((current) => ({
      ...current,
      authors: current.authors.map((author, i) => {
        if (i !== index) {
          return author;
        }
        const next = { ...author, [field]: value };
        // A renamed author may no longer be the imported GitHub user, so drop the stale login link.
        if ((field === 'givenNames' || field === 'familyNames') && next.githubLogin) {
          next.githubLogin = '';
        }
        return next;
      }),
    }));
  }

  function toggleAuthorCandidate(candidate, checked) {
    if (!checked) {
      const index = findMatchingAuthorIndex(form.authors, candidate, authorCandidates);
      if (index !== -1) {
        removeAuthor(index);
      }
      return;
    }

    setForm((current) => {
      if (findMatchingAuthorIndex(current.authors, candidate, authorCandidates) !== -1) {
        return current;
      }

      const next = {
        id: createAuthorId(),
        givenNames: candidate.givenNames,
        familyNames: candidate.familyNames,
        orcid: candidate.orcid ?? '',
        affiliation: candidate.affiliation ?? '',
        githubLogin: candidate.login ?? '',
      };
      const [first] = current.authors;
      const onlyBlank = current.authors.length === 1 && !first.givenNames && !first.familyNames && !first.orcid;
      return { ...current, authors: onlyBlank ? [next] : [...current.authors, next] };
    });
  }

  function addAuthor() {
    setForm((current) => ({
      ...current,
      authors: [...current.authors, createAuthor()],
    }));
  }

  function removeAuthor(index) {
    setTouchedFields((current) => removeAuthorTouchedFields(current, index));
    setForm((current) => ({
      ...current,
      authors:
        current.authors.length > 1
          ? current.authors.filter((_, i) => i !== index)
          : [createAuthor()],
    }));
    setOrcidSuggestions((current) => {
      const next = {};
      for (const [key, value] of Object.entries(current)) {
        const suggestionIndex = Number(key);
        if (!Number.isInteger(suggestionIndex) || suggestionIndex === index) {
          continue;
        }

        next[suggestionIndex > index ? suggestionIndex - 1 : suggestionIndex] = value;
      }
      return next;
    });
  }

  function reorderAuthor(index, direction) {
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= form.authors.length) {
      return;
    }

    setTouchedFields((current) => reorderAuthorTouchedFields(current, index, nextIndex));
    setForm((current) => {
      if (nextIndex < 0 || nextIndex >= current.authors.length) {
        return current;
      }

      const authors = [...current.authors];
      [authors[index], authors[nextIndex]] = [authors[nextIndex], authors[index]];

      return {
        ...current,
        authors,
      };
    });

    setOrcidSuggestions((current) => {
      const next = { ...current };
      const currentIndexValue = next[index];
      next[index] = next[nextIndex];
      next[nextIndex] = currentIndexValue;

      return next;
    });
  }

  async function resolveOrcidSuggestionsForAuthors(nextForm) {
    const lookup = orcidLookupRef.current;
    const generation = lookup.generation;
    const authors = Array.isArray(nextForm.authors) ? nextForm.authors : [];
    const nextAuthors = [...authors];
    const nextSuggestions = {};
    const nextAffiliations = {};
    const ambiguousAuthors = new Set(
      findPossibleAuthorDuplicates(authors).flatMap(({ left, right }) => [left, right]),
    );

    for (let index = 0; index < authors.length; index += 1) {
      if (!lookup.enabled || lookup.generation !== generation) {
        return { form: nextForm, suggestions: {}, affiliations: {} };
      }

      const author = authors[index];
      if (String(author?.orcid ?? '').trim()) {
        continue;
      }

      if (!String(author?.givenNames ?? '').trim() || !String(author?.familyNames ?? '').trim()) {
        continue;
      }

      try {
        const { suggestions, preferred, incomplete } = await lookup.search(author);
        if (!lookup.enabled || lookup.generation !== generation) {
          return { form: nextForm, suggestions: {}, affiliations: {} };
        }
        if (preferred && !ambiguousAuthors.has(index)) {
          nextAuthors[index] = {
            ...nextAuthors[index],
            orcid: preferred.orcid,
          };
          if (preferred.affiliations?.length) {
            nextAffiliations[normalizeOrcid(preferred.orcid)] = preferred.affiliations;
          }
          continue;
        }

        if (suggestions.length > 0 || incomplete) {
          nextSuggestions[index] = {
            loading: false,
            suggestions,
            error: incomplete ? INCOMPLETE_ORCID_SEARCH : '',
          };
        }
      } catch (error) {
        if (!lookup.enabled || lookup.generation !== generation) {
          return { form: nextForm, suggestions: {}, affiliations: {} };
        }
        nextSuggestions[index] = {
          loading: false,
          suggestions: [],
          error: error instanceof Error ? error.message : 'ORCID search failed.',
        };
      }
    }

    return {
      form: {
        ...nextForm,
        authors: nextAuthors,
      },
      suggestions: nextSuggestions,
      affiliations: nextAffiliations,
    };
  }

  async function handleImportGithubMetadata(forceRefresh = false) {
    const repoUrl = githubUrl.trim();

    if (!repoUrl) {
      setImportStatus({
        loading: false,
        warnings: [],
        review: null,
        healthScan: [],
        comparisons: [],
        errors: [{ kind: 'error', source: 'ui', code: 'empty-url', message: 'Paste a GitHub repository URL first.' }],
      });
      return;
    }

    setImportStatus({ loading: true, warnings: [], errors: [], review: null, healthScan: [], comparisons: [] });
    const requestId = importRequestIdRef.current + 1;
    importRequestIdRef.current = requestId;

    const importGithubMetadata = (url, options) => importCachedGithubMetadata(url, options, {
      forceRefresh,
      confirmStale: (timestamp) => importRequestIdRef.current === requestId && window.confirm(
        `GitHub rate-limited this request. Use the cached import from ${new Date(timestamp).toLocaleString()}? It may be out of date.`,
      ),
    });

    try {
      const result = await importGithubMetadata(repoUrl, {
        authToken: githubToken.trim(),
        ...(contributorLimit !== '' ? { contributorFallbackLimit: contributorLimit } : {}),
        contributorSince,
        contributorUntil,
      });

      if (importRequestIdRef.current !== requestId) {
        return;
      }

      let nextForm = metadataToForm(result.metadata, result.authorCandidates);
      let nextSuggestions = {};
      let nextAffiliations = {};
      const importedMeaningfulMetadata = hasMeaningfulMetadataValues(nextForm);

      if (result.errors.length === 0 && importedMeaningfulMetadata && orcidLookupRef.current.enabled) {
        const generation = orcidLookupRef.current.generation;
        const resolved = await resolveOrcidSuggestionsForAuthors(nextForm);
        if (orcidLookupRef.current.enabled && orcidLookupRef.current.generation === generation) {
          nextForm = resolved.form;
          nextSuggestions = resolved.suggestions;
          nextAffiliations = resolved.affiliations;
        }
      }

      if (importRequestIdRef.current !== requestId) {
        return;
      }

      setImportStatus({
        loading: false,
        warnings: result.warnings,
        errors: result.errors,
        review: importedMeaningfulMetadata ? (result.review || null) : null,
        healthScan: importedMeaningfulMetadata ? (Array.isArray(result.healthScan) ? result.healthScan : []) : [],
        comparisons: importedMeaningfulMetadata ? (Array.isArray(result.comparisons) ? result.comparisons : []) : [],
      });

      if (result.errors.length === 0) {
        const merged = mergeAuthorsByOrcid(nextForm.authors);
        setOrcidAffiliations(nextAffiliations);
        setAffiliationLookupStatus({});
        setAuthorMergeNotice(authorMergeNoticeText(merged.mergedCount));
        setTouchedFields({});
        setShowValidationErrors(false);
        clearExportNotice();
        setForm({ ...nextForm, authors: merged.authors });

        setOrcidSuggestions(
          remapAuthorSuggestions(
            nextSuggestions,
            merged.keptIndexes,
            merged.indexMap,
          ),
        );

        setAuthorCandidates(
          Array.isArray(result.authorCandidates)
            ? result.authorCandidates
            : [],
        );

        setCandidateCutoff({
          since: result.contributorSince ?? '',
          until: result.contributorUntil ?? '',
        });
      }
    } catch (error) {
      if (importRequestIdRef.current !== requestId) {
        return;
      }

      setImportStatus({
        loading: false,
        warnings: [],
        review: null,
        healthScan: [],
        comparisons: [],
        errors: [{
          kind: 'error',
          source: 'import',
          code: 'import-failed',
          message: error instanceof Error ? error.message : 'GitHub import failed unexpectedly.',
        }],
      });
    }
  }

  async function suggestOrcid(index) {
    const lookup = orcidLookupRef.current;
    if (!lookup.enabled) {
      return;
    }

    const generation = lookup.generation;
    const author = form.authors[index] ?? {};

    setOrcidSuggestions((current) => ({
      ...current,
      [index]: { loading: true, suggestions: [], error: '' },
    }));

    try {
      const { suggestions, incomplete } = await lookup.search(author);
      if (!lookup.enabled || lookup.generation !== generation) {
        return;
      }
      setOrcidSuggestions((current) => ({
        ...current,
        [index]: {
          loading: false,
          suggestions,
          error: incomplete
            ? INCOMPLETE_ORCID_SEARCH
            : suggestions.length > 0 ? '' : 'No ORCID candidates found.',
        },
      }));
    } catch (error) {
      if (!lookup.enabled || lookup.generation !== generation) {
        return;
      }
      setOrcidSuggestions((current) => ({
        ...current,
        [index]: {
          loading: false,
          suggestions: [],
          error: error instanceof Error ? error.message : 'ORCID search failed.',
        },
      }));
    }
  }

  function changeOrcidLookup(event) {
    const enabled = event.target.checked;
    orcidLookupRef.current.setEnabled(enabled);
    setOrcidLookupEnabled(enabled);
    if (!enabled) {
      setOrcidSuggestions({});
      setOrcidAffiliations({});
      setAffiliationLookupStatus({});
    }
  }

  async function suggestAffiliations(index) {
    const lookup = orcidLookupRef.current;
    if (!lookup.enabled) return;

    const orcid = form.authors[index]?.orcid ?? '';
    const key = normalizeOrcid(orcid);
    const generation = lookup.generation;
    setAffiliationLookupStatus((current) => ({ ...current, [key]: { loading: true, error: '' } }));

    try {
      const affiliations = await lookup.searchAffiliations(orcid);
      if (!lookup.enabled || lookup.generation !== generation) return;
      setOrcidAffiliations((current) => ({ ...current, [key]: affiliations }));
      setAffiliationLookupStatus((current) => ({
        ...current,
        [key]: { loading: false, error: affiliations.length ? '' : 'No public affiliations are listed for this ORCID.' },
      }));
    } catch (error) {
      if (!lookup.enabled || lookup.generation !== generation) return;
      setAffiliationLookupStatus((current) => ({
        ...current,
        [key]: { loading: false, error: error instanceof Error ? error.message : 'ORCID affiliation lookup failed.' },
      }));
    }
  }

  // Applies an author-list change, then merges rows that now share an ORCID.
  // Updates are functional so suggestion/edit results that land between render
  // and click are not overwritten; indexes are stable within a single event.
  function commitAuthorMerge(merged, transformAuthors, resolutions) {
    setForm((current) => ({
      ...current,
      authors: mergeAuthorsByOrcid(transformAuthors(current.authors), resolutions).authors,
    }));
    if (!merged.mergedCount) {
      return;
    }
    setAffiliationLookupStatus({});
    setOrcidSuggestions((current) => remapAuthorSuggestions(current, merged.keptIndexes, merged.indexMap));
    setTouchedFields((current) => remapAuthorTouchedFields(current, merged.indexMap));
    setAuthorMergeNotice(authorMergeNoticeText(merged.mergedCount));
  }

  function mergeDuplicateAuthors(resolutions) {
    const merged = mergeAuthorsByOrcid(form.authors, resolutions);
    if (!merged.mergedCount) {
      setAuthorMergeNotice('Authors sharing an ORCID have conflicting details; review them manually before merging.');
      return;
    }
    commitAuthorMerge(merged, (authors) => authors, resolutions);
  }

  function applySuggestedOrcid(index, candidate) {
    if (candidate.affiliations?.length) {
      setOrcidAffiliations((current) => ({
        ...current,
        [normalizeOrcid(candidate.orcid)]: candidate.affiliations,
      }));
    }
    setOrcidSuggestions((current) => ({
      ...current,
      [index]: { loading: false, suggestions: [], error: '' },
    }));
    const withOrcid = (authors) => authors.map((author, i) => (i === index ? { ...author, orcid: candidate.orcid } : author));
    commitAuthorMerge(mergeAuthorsByOrcid(withOrcid(form.authors)), withOrcid);
  }

  function handleDownloadCitation() {
    if (Object.keys(validationErrors).length > 0) {
      showValidationNotice(validationErrors);
      return;
    }

    if (!citationValidation.isValid) {
      setExportNotice({
        kind: 'validation',
        message: 'Cannot export CITATION.cff until validation issues are fixed.',
        details: citationValidation.errors,
      });
      return;
    }

    clearExportNotice();
    setIsDownloadingCitation(true);
    downloadCitationFile();
    setTimeout(() => {
      setIsDownloadingCitation(false);
    }, 500);
  }

  async function handleDownloadZenodo() {
    if (Object.keys(validationErrors).length > 0) {
      showValidationNotice(validationErrors);
      return;
    }

    if (!zenodoValidation.isValid) {
      setExportNotice({
        kind: 'validation',
        message: 'Cannot export .zenodo.json until validation issues are fixed.',
        details: zenodoValidation.errors,
      });
      return;
    }

    if (!confirmMissingZenodoReferences(zenodoPreview)) {
      return;
    }

    clearExportNotice();
    setIsDownloadingZenodo(true);

    try {
      await downloadZenodoFile();
    } finally {
      setTimeout(() => setIsDownloadingZenodo(false), 500);
    }
  }

  async function handleDownloadZip() {
    if (Object.keys(validationErrors).length > 0) {
      showValidationNotice(validationErrors);
      return;
    }

    if (!citationValidation.isValid) {
      setExportNotice({
        kind: 'validation',
        message: 'Cannot create ZIP until CITATION.cff validation issues are fixed.',
        details: citationValidation.errors,
      });
      return;
    }

    if (!zenodoValidation.isValid) {
      setExportNotice({
        kind: 'validation',
        message: 'Cannot create ZIP until .zenodo.json validation issues are fixed.',
        details: zenodoValidation.errors,
      });
      return;
    }

    if (!confirmMissingZenodoReferences(zenodoPreview)) {
      return;
    }

    clearExportNotice();
    setIsZipping(true);

    try {
      const zipBlob = await createMetadataZipBlob(
        citationPreview,
        zenodoPreview,
        metadataValidationReport,
      );
      const safeTitle = String(normalizedForm.title || 'opencite-metadata')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'opencite-metadata';

      if (canUseNativeFilePicker()) {
        const saved = await saveFileWithPicker(
          `${safeTitle}.zip`,
          zipBlob,
          'application/zip',
          [{ description: 'OpenCite metadata ZIP', accept: { 'application/zip': ['.zip'] } }],
        );

        if (saved) {
          return;
        }
      }

      downloadFile(`${safeTitle}.zip`, zipBlob, 'application/zip');
    } catch (error) {
      alert(`Could not create ZIP file: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setIsZipping(false);
    }
  }

  async function handleCopyPreview() {
    if (copyState !== 'idle') {
      return;
    }

    const previewText = previewType === 'citation' ? citationPreview : zenodoPreview;

    try {
      setCopyState('copying');

      if (!navigator?.clipboard?.writeText) {
        throw new Error('Clipboard API is unavailable in this browser context.');
      }

      await navigator.clipboard.writeText(previewText);
      setCopyState('copied');
    } catch (error) {
      console.error('Could not copy preview to clipboard:', error);
      setCopyState('error');
    } finally {
      setTimeout(() => {
        setCopyState('idle');
      }, 2000);
    }
  }

  return (
    <main className="app-shell">
      <section className="card">
        <div className="hero">
          <div className="hero-header">
            <p className="eyebrow">OpenCite</p>
            <button
              type="button"
              className="secondary theme-toggle"
              onClick={toggleTheme}
              aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
              aria-pressed={theme === 'dark'}
              title={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
            >
              <span aria-hidden="true">{theme === 'light' ? '☾' : '☀'}</span>
            </button>
          </div>
          <p className="visually-hidden" role="status">
            {theme === 'light' ? 'Light mode enabled.' : 'Dark mode enabled.'}
          </p>
          <h1>{activePage === 'generator' ? 'Generate citation metadata from one clean form.' : 'Run a citation health review for any GitHub repository.'}</h1>
          <p className="lede">
            {activePage === 'generator'
              ? (
                <>
                  Fill in the metadata once, then download both <strong>CITATION.cff</strong> and
                  <strong> .zenodo.json</strong>.
                </>
              )
              : 'Analyze existing repository metadata and get actionable recommendations before deciding what to update or regenerate.'}
          </p>
        </div>

        <div className="page-tabs" role="tablist" aria-label="OpenCite pages">
          <button
            type="button"
            role="tab"
            aria-selected={activePage === 'generator'}
            className={activePage === 'generator' ? 'tab-active' : 'secondary'}
            onClick={() => setActivePage('generator')}
          >
            Metadata Generator
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activePage === 'review'}
            className={activePage === 'review' ? 'tab-active' : 'secondary'}
            onClick={() => setActivePage('review')}
          >
            Citation Health Review
          </button>
        </div>

        <section className="pipeline-card" aria-labelledby="pipeline-title">
          <h2 id="pipeline-title">Progress</h2>
          <ol className="pipeline-list">
            {PIPELINE_STEPS.map((label, index) => {
              const stepNumber = index + 1;
              const state = stepNumber < currentPipelineStep
                ? 'complete'
                : stepNumber === currentPipelineStep
                  ? 'current'
                  : 'upcoming';
              const statusText = state === 'complete' ? ' (complete)' : state === 'current' ? ' (current step)' : ' (not started)';

              return (
                <li
                  key={label}
                  className={`pipeline-step pipeline-step-${state}`}
                  aria-current={state === 'current' ? 'step' : undefined}
                >
                  <span className="step-badge" aria-hidden="true">{state === 'complete' ? '✓' : stepNumber}</span>
                  <span>
                    {label}
                    <span className="visually-hidden">{statusText}</span>
                  </span>
                </li>
              );
            })}
          </ol>
        </section>

        <section className="learn-more-panel" aria-label="Citation and release resources">
          <h2>Learn More</h2>
          <p>
            Reference these guides while preparing release metadata and citation files.
          </p>
          <ul>
            <li>
              <a
                href="https://force11.org/info/software-citation-principles/"
                target="_blank"
                rel="noreferrer"
              >
                Software citation practices (FORCE11 principles)
              </a>
            </li>
            <li>
              <a
                href="https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository"
                target="_blank"
                rel="noreferrer"
              >
                GitHub release workflow
              </a>
            </li>
            <li>
              <a
                href="https://help.zenodo.org/docs/github/"
                target="_blank"
                rel="noreferrer"
              >
                Zenodo GitHub integration guide
              </a>
            </li>
            <li>
              <a
                href="https://github.com/citation-file-format/citation-file-format/blob/main/schema-guide.md"
                target="_blank"
                rel="noreferrer"
              >
                Citation File Format schema guide
              </a>
            </li>
          </ul>
        </section>

        {activePage === 'generator' && exportNotice.kind === 'validation' && (
          <div ref={exportNoticeRef} className="export-notice export-notice-warning" role="alert" aria-live="polite" tabIndex={-1}>
            <strong>{exportNotice.message}</strong>
            {exportNotice.details.length > 0 && (
              <ul>
                {exportNotice.details.slice(0, 5).map((detail, index) => (
                  <li key={`${detail}-${index}`}>{detail}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        {activePage === 'generator' && importStatus.healthScan.length > 0 && (
          <div className="feedback-block feedback-health" role="status" aria-live="polite">
            <strong>Citation Health Scan Summary</strong>
            <ul>
              <li>Errors to fix: {importReviewSummary.errorCount}</li>
              <li>Warnings to review: {importReviewSummary.warningCount}</li>
              <li>Passing checks: {importReviewSummary.passCount}</li>
            </ul>
          </div>
        )}

        {activePage === 'generator' && (
          <div className="import-panel compact-import full-width">
            <label>
              <span>Import metadata from GitHub repository</span>
              <input
                value={githubUrl}
                onChange={(event) => setGithubUrl(event.target.value)}
                placeholder="https://github.com/imageomics/OpenCite"
              />
            </label>
            <label>
              <span>GitHub token (optional)</span>
              <input
                type="password"
                value={githubToken}
                onChange={(event) => setGithubToken(event.target.value)}
                placeholder="For higher GitHub API limits"
                autoComplete="off"
              />
            </label>
            <ContributorImportOptions
              limit={contributorLimit}
              since={contributorSince}
              until={contributorUntil}
              onLimitChange={setContributorLimit}
              onSinceChange={setContributorSince}
              onUntilChange={setContributorUntil}
            />
            <p className="import-note">
              Use a fine-grained token with public repository read access for higher API limits. This works even when the repository does not have a <strong>CITATION.cff</strong> file.
            </p>
            <div className="actions">
              <button type="button" onClick={() => handleImportGithubMetadata()} disabled={importStatus.loading}>
                {importStatus.loading ? 'Importing…' : 'Import GitHub metadata'}
              </button>
              <button type="button" className="secondary" onClick={() => handleImportGithubMetadata(true)} disabled={importStatus.loading}>
                Refresh from GitHub
              </button>
              <button type="button" className="secondary" onClick={() => setActivePage('review')}>
                Open Full Citation Review
              </button>
            </div>
            {(importStatus.errors.length > 0 || warningDisplayList.length > 0 || fileProblemNotices.length > 0) && (
              <div className="import-feedback">
                {importStatus.errors.length > 0 && (
                  <div className="feedback-block feedback-error">
                    <strong>Import errors</strong>
                    <ul>
                      {importStatus.errors.map((entry, index) => (
                        <li key={`generator-error-${entry.code}-${index}`}>{entry.message}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {(warningDisplayList.length > 0 || fileProblemNotices.length > 0) && (
                  <div className="feedback-block feedback-warning">
                    <strong>Import warnings</strong>
                    <ul>
                      {fileProblemNotices.map((notice) => (
                        <li key={`generator-file-${notice}`}>
                          {notice} —{' '}
                          <button type="button" className="jump-link" onClick={() => setActivePage('review')}>
                            see Full Citation Review
                          </button>
                          .
                        </li>
                      ))}
                      {warningDisplayList.map((message, index) => (
                        <li key={`generator-warning-${index}`}>{message}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {activePage === 'review' && (
          <div className="import-panel full-width">
          <label>
            <span>Import from GitHub repository</span>
            <input
              value={githubUrl}
              onChange={(event) => setGithubUrl(event.target.value)}
              placeholder="https://github.com/imageomics/OpenCite"
            />
          </label>
          <label>
            <span>GitHub token (optional)</span>
            <input
              type="password"
              value={githubToken}
              onChange={(event) => setGithubToken(event.target.value)}
              placeholder="For higher GitHub API limits"
              autoComplete="off"
            />
          </label>
          <ContributorImportOptions
            limit={contributorLimit}
            since={contributorSince}
            until={contributorUntil}
            onLimitChange={setContributorLimit}
            onSinceChange={setContributorSince}
            onUntilChange={setContributorUntil}
          />
          <div className="actions">
            <button type="button" onClick={() => handleImportGithubMetadata()} disabled={importStatus.loading}>
              {importStatus.loading ? 'Importing…' : 'Import GitHub metadata'}
            </button>
            <button type="button" className="secondary" onClick={() => handleImportGithubMetadata(true)} disabled={importStatus.loading}>
              Refresh from GitHub
            </button>
          </div>
          {(importStatus.errors.length > 0 || importStatus.warnings.length > 0 || importStatus.review || importStatus.healthScan.length > 0 || importStatus.comparisons.length > 0) && (
            <div className="import-feedback">
              {importStatus.errors.length > 0 && (
                <div className="feedback-block feedback-error">
                  <strong>Import errors</strong>
                  <ul>
                    {importStatus.errors.map((entry, index) => (
                      <li key={`error-${entry.code}-${index}`}>{entry.message}</li>
                    ))}
                  </ul>
                </div>
              )}
              {warningDisplayList.length > 0 && (
                <div className="feedback-block feedback-warning">
                  <strong>Import warnings</strong>
                  <ul>
                    {warningDisplayList.map((message, index) => (
                      <li key={`warning-group-${index}`}>{message}</li>
                    ))}
                  </ul>
                </div>
              )}
              {(importStatus.review || importStatus.healthScan.length > 0 || importStatus.comparisons.length > 0) && (
                <div className="feedback-block feedback-health">
                  <strong>Citation Health Scan Summary</strong>
                  <p className="review-summary">
                    <span className="review-label">File and schema validation{fileValidationStatus ? ':' : ''}</span>
                    {fileValidationStatus ? ` ${fileValidationStatus}` : ''}
                  </p>
                  {fileStateFindings.length > 0 ? (
                    <ul>
                      {fileStateFindings.map((finding, index) => {
                        const comparisonTarget = comparisonFileTargets[finding.file];
                        const errorDetails = (Array.isArray(finding.details) ? finding.details : [])
                          .map((detail) => String(detail ?? '').trim().replace(/\.$/, ''))
                          .filter(Boolean);
                        // With itemized errors, show just "is invalid" on the main line.
                        const fullText = stripLeadingFileName(finding.message, finding.file);
                        const summaryText = (errorDetails.length > 0 ? fullText.replace(/:.*$/, '') : fullText).replace(/\.$/, '');
                        const notes = fileValidationNotes[finding.file] || [];
                        return (
                          <li key={`file-finding-${finding.id || index}`}>
                            [{formatReviewStatus(finding.status)} | {formatReviewAction(finding.action)}]
                            {finding.file ? ` ${finding.file}:` : ''} {summaryText}
                            {errorDetails.length > 0 || notes.length > 0 ? (
                              <ul className="file-validation-notes">
                                {errorDetails.map((detail, detailIndex) => (
                                  <li key={`file-error-${finding.file}-${detailIndex}`}>{detail}</li>
                                ))}
                                {notes.map((note, noteIndex) => (
                                  <li key={`file-note-${finding.file}-${noteIndex}`}>{note}</li>
                                ))}
                              </ul>
                            ) : null}
                            {comparisonTarget ? (
                              <div className="file-validation-link">
                                {renderJumpLabel('Field-by-Field Comparison', comparisonTarget, true)}
                              </div>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  ) : metadataFileChecks.length > 0 && (
                    <ul className="health-list">
                      {metadataFileChecks.map((check, index) => renderHealthCheckCard(check, `metadata-file-${index}`))}
                    </ul>
                  )}
                  <ul className="review-summary review-subheading review-count-list">
                    <li>
                      <span className="review-label">Errors to fix:</span>{' '}
                      {renderCountBreakdown(importReviewSummary.breakdown.error, 'health-error-section', '')}
                    </li>
                    <li>
                      <span className="review-label">Warnings to review:</span>{' '}
                      {renderCountBreakdown(importReviewSummary.breakdown.warning, 'health-warning-section', 'comparison-review-section')}
                    </li>
                    <li>
                      <span className="review-label">Passing checks:</span>{' '}
                      {renderCountBreakdown(importReviewSummary.breakdown.pass, 'health-pass-section', 'comparison-identical-section')}
                    </li>
                  </ul>
                  <p className="review-summary review-subheading">
                    Import review never overwrites repository files automatically; you choose what to update.
                  </p>
                  {importStatus.healthScan.length > 0 && (
                    <div className="actions">
                      <button type="button" onClick={openReviewedMetadataInGenerator}>
                        Open Reviewed Metadata In Editor
                      </button>
                    </div>
                  )}
                </div>
              )}
              {importStatus.healthScan.some((check) => !isMetadataFileCheck(check)) && (
                <div className="feedback-block feedback-review">
                  <strong>Metadata Review</strong>
                  {healthErrorChecks.length > 0 && (
                    <div className="health-group" id="health-error-section">
                      <h3>Health check errors (fix)</h3>
                      <ul className="health-list">
                        {healthErrorChecks.map((check, index) => renderHealthCheckCard(check, `health-error-${index}`))}
                      </ul>
                    </div>
                  )}

                  {healthWarningChecks.length > 0 && (
                    <div className="health-group" id="health-warning-section">
                      <h3>Health check warnings (review)</h3>
                      <ul className="health-list">
                        {healthWarningChecks.map((check, index) => renderHealthCheckCard(check, `health-warning-${index}`))}
                      </ul>
                    </div>
                  )}

                  {healthPassChecks.length > 0 && (
                    // Passing checks are collapsed by default; the summary link expands this section.
                    <details className="health-group comparison-section-collapsible" id="health-pass-section">
                      <summary><h3>Passing health checks ({healthPassChecks.length})</h3></summary>
                      <ul className="health-list">
                        {healthPassChecks.map((check, index) => renderHealthCheckCard(check, `health-pass-${index}`))}
                      </ul>
                    </details>
                  )}
                </div>
              )}
              {comparisonSections.length > 0 && (
                <div className="feedback-block feedback-comparison" id="comparison-section">
                  <strong>Field-by-field comparison (existing files vs live GitHub metadata)</strong>
                  {comparisonSections.map((section) => {
                    const groupList = section.groups.map((group) => (
                      <div key={group.id} id={group.id} className="comparison-file-group">
                        <h4>{group.label}</h4>
                        <ul className="comparison-list">
                          {group.items.map((item, index) => (
                            <li key={`comparison-${item.file}-${item.field}-${index}`} className="comparison-item">
                              <div className="comparison-header">
                                <strong>{formatComparisonFieldLabel(item.field)}</strong>
                                <span className={comparisonStatusClass(item.status)}>{formatComparisonStatus(item.status)}</span>
                              </div>
                              <p><span>Current:</span> {item.currentValue || '(missing)'}</p>
                              <p><span>GitHub:</span> {item.githubValue || '(cannot determine)'}</p>
                              <p><span>Recommendation:</span> {item.recommendation}</p>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ));

                    // Identical fields are collapsed by default so differences stand out.
                    return section.key === 'identical' ? (
                      <details key={section.key} id={section.id} className="health-group comparison-section-collapsible">
                        <summary><h3>{section.title} ({section.count})</h3></summary>
                        {groupList}
                      </details>
                    ) : (
                      <div key={section.key} id={section.id} className="health-group">
                        <h3>{section.title} ({section.count})</h3>
                        {groupList}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
          </div>
        )}

        {activePage === 'generator' && (
          <>
            <AuthorCandidates
              candidates={authorCandidates}
              authors={form.authors}
              since={candidateCutoff.since}
              until={candidateCutoff.until}
              onToggle={toggleAuthorCandidate}
            />
            <MetadataForm
              formRef={metadataFormRef}
              form={form}
              typeOptions={typeOptions}
              licenseOptions={licenseOptions}
              grantSuggestions={grantSuggestions}
              errors={validationErrors}
              touchedFields={touchedFields}
              orcidActionsDisabled={orcidActionsDisabled}
              showValidationErrors={showValidationErrors}
              orcidSuggestions={orcidSuggestions}
              orcidAffiliations={orcidAffiliations}
              affiliationLookupStatus={affiliationLookupStatus}
              orcidLookupEnabled={orcidLookupEnabled}
              changeOrcidLookup={changeOrcidLookup}
              updateField={updateField}
              appendGrantSuggestion={appendGrantSuggestion}
              appendAllGrantSuggestions={appendAllGrantSuggestions}
              updateAuthorField={updateAuthorField}
              mergeDuplicateAuthors={mergeDuplicateAuthors}
              authorMergeNotice={authorMergeNotice}
              suggestOrcid={suggestOrcid}
              suggestAffiliations={suggestAffiliations}
              applySuggestedOrcid={applySuggestedOrcid}
              reorderAuthor={reorderAuthor}
              addAuthor={addAuthor}
              removeAuthor={removeAuthor}
            />

            <div className="actions">
              <button
                type="button"
                onClick={handleDownloadCitation}
                disabled={isDownloadingCitation}
                className={isDownloadingCitation ? 'loading-button' : ''}
              >
                {isDownloadingCitation && <span className="button-spinner" aria-hidden="true" />}
                {isDownloadingCitation ? 'Generating CITATION.cff…' : 'Generate CITATION.cff'}
              </button>
              <button
                type="button"
                className={`secondary ${isDownloadingZenodo ? 'loading-button' : ''}`}
                onClick={handleDownloadZenodo}
                disabled={isDownloadingZenodo}
              >
                {isDownloadingZenodo && <span className="button-spinner" aria-hidden="true" />}
                {isDownloadingZenodo ? 'Generating .zenodo.json…' : 'Generate .zenodo.json'}
              </button>
              <button
                type="button"
                className={`secondary ${isZipping ? 'loading-button' : ''}`}
                onClick={handleDownloadZip}
                disabled={isZipping}
              >
                {isZipping && <span className="button-spinner" aria-hidden="true" />}
                {isZipping ? 'Creating ZIP…' : 'Download ZIP (All Files)'}
              </button>
            </div>
            <p className="filename-note">
              Keep the Zenodo filename as <strong>.zenodo.json</strong> for downstream tooling compatibility. The ZIP now includes <strong>METADATA_VALIDATION.txt</strong> with export checks and a <strong>.github/workflows/validate-zenodo.yaml</strong> workflow that validates <strong>.zenodo.json</strong> on GitHub. Files and folders starting with a dot (like <strong>.zenodo.json</strong> and <strong>.github</strong>) may be hidden by your file manager; turn on "show hidden files" to see them.
            </p>

            <div className="preview">
              <div>
                <h2>Preview</h2>
                <div className="actions">
                  <button
                    type="button"
                    className={previewType === 'citation' ? '' : 'secondary'}
                    onClick={() => setPreviewType('citation')}
                  >
                    CITATION.cff
                  </button>
                  <button
                    type="button"
                    className={previewType === 'zenodo' ? '' : 'secondary'}
                    onClick={() => setPreviewType('zenodo')}
                  >
                    .zenodo.json
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={handleCopyPreview}
                    disabled={copyState !== 'idle'}
                  >
                    {copyState === 'copied'
                      ? '✓ Copied!'
                      : copyState === 'error'
                        ? 'Copy failed'
                        : copyState === 'copying'
                          ? 'Copying...'
                          : 'Copy'}
                  </button>
                </div>
                <pre>{previewType === 'citation' ? citationPreview : zenodoPreview}</pre>
              </div>
            </div>
          </>
        )}

        <footer className="app-footer" aria-label="Project acknowledgements">
          <h3>About OpenCite</h3>
          <p>
            OpenCite helps researchers create standardized citation metadata for research software.
          </p>
          <p>
            This work was supported by both the{' '}
            <a href="https://imageomics.org/" target="_blank" rel="noreferrer">Imageomics Institute</a>
            {' '}and the{' '}
            <a href="http://abcresearchcenter.org/" target="_blank" rel="noreferrer">AI and Biodiversity Change (ABC) Global Center</a>
            . The Imageomics Institute is funded by the U.S. National Science Foundation&apos;s Harnessing the Data Revolution (HDR) program under{' '}
            <a href="https://www.nsf.gov/awardsearch/showAward?AWD_ID=2118240" target="_blank" rel="noreferrer">Award #2118240</a>
            {' '}(Imageomics: A New Frontier of Biological Information Powered by Knowledge-Guided Machine Learning). The ABC Global Center is funded by the U.S. National Science Foundation under{' '}
            <a href="https://www.nsf.gov/awardsearch/showAward?AWD_ID=2330423&amp;HistoricalAwards=false" target="_blank" rel="noreferrer">Award No. 2330423</a>
            {' '}and Natural Sciences and Engineering Research Council of Canada under{' '}
            <a href="https://www.nserc-crsng.gc.ca/ase-oro/Details-Detailles_eng.asp?id=782440" target="_blank" rel="noreferrer">Award No. 585136</a>
            . Any opinions, findings and conclusions or recommendations expressed in this material are those of the author(s) and do not necessarily reflect the views of the funding agencies.
          </p>
          <p>
            Contributors: Isabella Lo and Elizabeth Campolongo.
          </p>
          <p>
            <a href="https://github.com/Imageomics/OpenCite" target="_blank" rel="noreferrer">
              View OpenCite on GitHub
            </a>
            {' • '}
            <a href="https://imageomics.github.io/Collaborative-distributed-science-guide/" target="_blank" rel="noreferrer">
              Read the Collaborative Distributed Science Guide
            </a>
          </p>
          <p>OpenCite version {APP_VERSION}</p>
        </footer>
      </section>
    </main>
  );
}
