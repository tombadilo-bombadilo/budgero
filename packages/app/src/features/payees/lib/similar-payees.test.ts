import { cleanPayeeName, findSimilarPayees, similarPayeeKey } from './similar-payees';

const groups = (...names: string[]) =>
  findSimilarPayees(names.map((Name) => ({ Name, UsageCount: 1 }))).map((group) => ({
    name: group.suggestedName,
    variants: group.variants.map((variant) => variant.Name).sort(),
  }));

describe('similar payees', () => {
  it('groups names that differ by a transaction code', () => {
    expect(groups('Spotify *123456', 'Spotify *789012', 'Netflix')).toEqual([
      { name: 'Spotify', variants: ['Spotify *123456', 'Spotify *789012'] },
    ]);
    expect(groups('AMZN Mktp US*2K4AB1230', 'AMZN Mktp US*9Z8XY7650')[0].name).toBe('AMZN Mktp US');
  });

  it('groups web addresses with the plain name, ignoring www, the ending, spaces and case', () => {
    expect(groups('toystore.co', 'www.toystore.com')).toEqual([
      { name: 'Toystore', variants: ['toystore.co', 'www.toystore.com'] },
    ]);
    expect(groups('https://www.toystore.co.uk/shop', 'Toy Store')[0].name).toBe('Toy Store');
    expect(groups('TESCO-STORES 2284', 'Tesco Stores')[0].name).toBe('Tesco Stores');
  });

  it('ignores a code in the middle', () => {
    expect(groups('Uber 83920 Trip', 'Uber 11204 Trip')[0].name).toBe('Uber Trip');
  });

  it('keeps different payees apart', () => {
    expect(
      groups(
        'Studio 54',
        'Studio 55',
        'Transfer : Savings 1234',
        'Transfer : Savings 5678',
        '1001 2222',
        '1001 3333',
        'St. Mary',
        'St. John'
      )
    ).toEqual([]);
  });

  it('prefers a mixed-case spelling over a more used bank spelling', () => {
    const [group] = findSimilarPayees([
      { Name: 'SPOTIFY 4411', UsageCount: 40 },
      { Name: 'Spotify', UsageCount: 2 },
    ]);
    expect(group.suggestedName).toBe('Spotify');
    expect(group.variants[0].Name).toBe('SPOTIFY 4411');
  });

  it('never suggests an empty name', () => {
    expect(cleanPayeeName('*')).toBe('*');
    expect(cleanPayeeName('REWE.')).toBe('REWE');
    expect(similarPayeeKey('***')).toBe('');
  });
});
