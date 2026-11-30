import { authorsLikelyMatch } from '../services/githubImporterAuthors.js';
import { givenNamesHavePrefix } from './authors.js';
import { isValidOrcidFormat, normalizeOrcid } from './orcid.js';

function validOrcid(author) {
  const value = String(author?.orcid ?? '').trim();
  return value && isValidOrcidFormat(value) ? normalizeOrcid(value).toLowerCase() : '';
}

function normalizedField(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function mergeAuthorsByOrcid(authors) {
  const groups = new Map();
  authors.forEach((author, index) => {
    const orcid = validOrcid(author);
    if (orcid) {
      groups.set(orcid, [...(groups.get(orcid) ?? []), index]);
    }
  });

  const mergedByIndex = new Map();
  const removed = new Set();
  for (const indexes of groups.values()) {
    if (indexes.length < 2) continue;

    const fields = ['givenNames', 'familyNames', 'affiliation'];
    const hasConflicts = fields.some((field) => (
      new Set(indexes.map((index) => normalizedField(authors[index][field])).filter(Boolean)).size > 1
    ));
    if (hasConflicts) continue;

    const first = indexes[0];
    const merged = { ...authors[first] };
    for (const index of indexes.slice(1)) {
      for (const field of fields) {
        if (!normalizedField(merged[field]) && normalizedField(authors[index][field])) {
          merged[field] = authors[index][field];
        }
      }
      removed.add(index);
    }
    mergedByIndex.set(first, merged);
  }

  const keptIndexes = authors.map((_, index) => index).filter((index) => !removed.has(index));
  return {
    authors: keptIndexes.map((index) => mergedByIndex.get(index) ?? authors[index]),
    keptIndexes,
    mergedCount: removed.size,
  };
}

export function findPossibleAuthorDuplicates(authors) {
  const pairs = [];
  for (let left = 0; left < authors.length; left += 1) {
    for (let right = left + 1; right < authors.length; right += 1) {
      const first = authors[left];
      const second = authors[right];
      const firstOrcid = validOrcid(first);
      const secondOrcid = validOrcid(second);
      if (firstOrcid && firstOrcid === secondOrcid) {
        pairs.push({ left, right, sameOrcid: true });
      } else if (
        !(firstOrcid && secondOrcid)
        && normalizedField(first?.givenNames) && normalizedField(first?.familyNames)
        && normalizedField(second?.givenNames) && normalizedField(second?.familyNames)
        && (authorsLikelyMatch(first, second)
          || (normalizedField(first.familyNames) === normalizedField(second.familyNames)
            && givenNamesHavePrefix(first.givenNames, second.givenNames)))
      ) {
        pairs.push({ left, right, sameOrcid: false });
      }
    }
  }
  return pairs;
}

export function remapAuthorSuggestions(suggestions, keptIndexes) {
  const remapped = {};
  keptIndexes.forEach((oldIndex, newIndex) => {
    if (Object.hasOwn(suggestions, oldIndex) && !suggestions[oldIndex]?.loading) {
      remapped[newIndex] = suggestions[oldIndex];
    }
  });
  return remapped;
}

export function remapAuthorTouchedFields(touchedFields, keptIndexes) {
  const indexMap = new Map(keptIndexes.map((oldIndex, newIndex) => [oldIndex, newIndex]));
  return Object.fromEntries(Object.entries(touchedFields).flatMap(([key, value]) => {
    const match = key.match(/^authors\.(\d+)\.(.+)$/);
    if (!match) return [[key, value]];
    const index = indexMap.get(Number(match[1]));
    return index === undefined ? [] : [[`authors.${index}.${match[2]}`, value]];
  }));
}
