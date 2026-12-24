/** By name as people read it: "2 Savings" before "10 Cash", upper and lower case together. */
export function sortByName<T extends { Name: string }>(items: readonly T[], locale: string): T[] {
  const collator = new Intl.Collator(locale, { sensitivity: 'base', numeric: true });
  return [...items].sort((a, b) => collator.compare(a.Name, b.Name));
}
