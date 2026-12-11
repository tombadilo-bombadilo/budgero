import { splitExistingSelection } from './selection';

describe('splitExistingSelection', () => {
  it('keeps the rows that still exist and counts the gone ones', () => {
    expect(splitExistingSelection([1, 2, 3], [{ ID: 1 }, { ID: 3 }, { ID: 9 }])).toEqual({
      existing: [1, 3],
      missingCount: 1,
    });
  });

  it('reports every id as missing when none exist', () => {
    expect(splitExistingSelection([4, 5], [])).toEqual({ existing: [], missingCount: 2 });
  });
});
