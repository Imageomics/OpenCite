function remapAuthorTouchedFields(touchedFields, getNextIndex) {
  const next = {};

  for (const [key, value] of Object.entries(touchedFields)) {
    const match = key.match(/^authors\.(\d+)\.(.+)$/);
    if (!match) {
      next[key] = value;
      continue;
    }

    const index = Number(match[1]);
    const nextIndex = getNextIndex(index);
    if (nextIndex !== null) {
      next[`authors.${nextIndex}.${match[2]}`] = value;
    }
  }

  next.authors = true;
  return next;
}

export function removeAuthorTouchedFields(touchedFields, removedIndex) {
  return remapAuthorTouchedFields(touchedFields, (index) => {
    if (index === removedIndex) {
      return null;
    }

    return index > removedIndex ? index - 1 : index;
  });
}

export function reorderAuthorTouchedFields(touchedFields, firstIndex, secondIndex) {
  return remapAuthorTouchedFields(touchedFields, (index) => {
    if (index === firstIndex) {
      return secondIndex;
    }

    if (index === secondIndex) {
      return firstIndex;
    }

    return index;
  });
}
