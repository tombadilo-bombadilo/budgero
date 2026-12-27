export function isCategoryVisibleInPicker(name: string, includeTransfers = false): boolean {
  return includeTransfers || name.trim().toLowerCase() !== 'transfers';
}

/**
 * How well a category matches what was typed: 1 = by its own name, 0.5 = with
 * the help of its group's name, 0 = not at all. Every typed word must match.
 */
export function categorySearchScore(search: string, name: string, groupName = ''): 0 | 0.5 | 1 {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const own = name.toLowerCase();
  if (words.every((word) => own.includes(word))) return 1;
  const withGroup = `${own}\n${groupName.toLowerCase()}`;
  return words.every((word) => withGroup.includes(word)) ? 0.5 : 0;
}
