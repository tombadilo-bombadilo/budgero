import { getRuntime, setRuntime } from './runtime';

describe('runtime holder', () => {
  afterEach(() => setRuntime(null));

  it('starts empty', () => expect(getRuntime()).toBeNull());

  it('returns what was set, and null after reset', () => {
    const rt = { services: () => ({}) as never, mutationsRouter: () => null };
    setRuntime(rt);
    expect(getRuntime()).toBe(rt);
    setRuntime(null);
    expect(getRuntime()).toBeNull();
  });
});
