import { authorsLikelyMatch, givenNamesHavePrefix } from './authors.js';
import { isValidOrcidFormat, normalizeOrcid } from './orcid.js';

function validOrcid(author) {
  const value = String(author?.orcid ?? '').trim();
  return value && isValidOrcidFormat(value) ? normalizeOrcid(value).toLowerCase() : '';
}

function normalizedField(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

const mergeFields = ['givenNames', 'familyNames', 'affiliation'];

function orcidGroups(authors) {
  const groups = new Map();
  authors.forEach((author, index) => {
    const orcid = validOrcid(author);
    if (orcid) {
      groups.set(orcid, [...(groups.get(orcid) ?? []), index]);
    }
  });
  return groups;
}

function conflictingFields(authors, indexes) {
  return Object.fromEntries(mergeFields.flatMap((field) => {
    const options = new Map();
    for (const index of indexes) {
      const value = authors[index][field];
      const normalized = normalizedField(value);
      if (normalized && !options.has(normalized)) {
        options.set(normalized, { value, index });
      }
    }
    return options.size > 1 ? [[field, [...options.values()]]] : [];
  }));
}

export function findOrcidMergeConflicts(authors) {
  return [...orcidGroups(authors)].flatMap(([orcid, indexes]) => {
    if (indexes.length < 2) return [];
    const fields = conflictingFields(authors, indexes);
    return Object.keys(fields).length ? [{ orcid, indexes, fields }] : [];
  });
}

export function mergeAuthorsByOrcid(authors, resolutions = {}) {
  const mergedByIndex = new Map();
  const removed = new Set();
  const representative = authors.map((_, index) => index);
  for (const [orcid, indexes] of orcidGroups(authors)) {
    if (indexes.length < 2) continue;

    const conflicts = conflictingFields(authors, indexes);
    const choices = resolutions[orcid] ?? {};
    if (Object.entries(conflicts).some(([field, options]) => (
      !options.some(({ value }) => value === choices[field])
    ))) continue;

    const first = indexes[0];
    const merged = { ...authors[first] };
    for (const field of Object.keys(conflicts)) {
      merged[field] = choices[field];
    }
    for (const index of indexes.slice(1)) {
      for (const field of mergeFields) {
        if (!normalizedField(merged[field]) && normalizedField(authors[index][field])) {
          merged[field] = authors[index][field];
        }
      }
      removed.add(index);
      representative[index] = first;
    }
    mergedByIndex.set(first, merged);
  }

  const keptIndexes = authors.map((_, index) => index).filter((index) => !removed.has(index));
  const newIndexes = new Map(keptIndexes.map((index, newIndex) => [index, newIndex]));
  return {
    authors: keptIndexes.map((index) => mergedByIndex.get(index) ?? authors[index]),
    keptIndexes,
    indexMap: representative.map((index) => newIndexes.get(index)),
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

export function existingAuthorOrcidSuggestions(authors, index, duplicates) {
  if (String(authors[index]?.orcid ?? '').trim()) return [];

  const seen = new Set();
  return duplicates.flatMap(({ left, right, sameOrcid }) => {
    if (sameOrcid || (left !== index && right !== index)) return [];
    const author = authors[left === index ? right : left];
    const orcid = validOrcid(author);
    if (!orcid || seen.has(orcid)) return [];
    seen.add(orcid);
    return [{
      orcid: normalizeOrcid(author.orcid),
      label: [author.givenNames, author.familyNames].filter(Boolean).join(' '),
      affiliations: author.affiliation ? [author.affiliation] : [],
      source: 'author-list',
    }];
  });
}

export function remapAuthorSuggestions(suggestions, keptIndexes, indexMap) {
  const remapped = {};
  keptIndexes.forEach((oldIndex, newIndex) => {
    const merged = indexMap && indexMap.filter((index) => index === newIndex).length > 1;
    if (!merged && Object.hasOwn(suggestions, oldIndex) && !suggestions[oldIndex]?.loading) {
      remapped[newIndex] = suggestions[oldIndex];
    }
  });
  return remapped;
}

export function remapAuthorTouchedFields(touchedFields, indexMap) {
  const remapped = {};
  for (const [key, value] of Object.entries(touchedFields)) {
    const match = key.match(/^authors\.(\d+)\.(.+)$/);
    const index = match ? indexMap[Number(match[1])] : undefined;
    if (!match) {
      remapped[key] = value;
    } else if (index !== undefined) {
      const nextKey = `authors.${index}.${match[2]}`;
      remapped[nextKey] = Boolean(remapped[nextKey] || value);
    }
  }
  return remapped;
}
