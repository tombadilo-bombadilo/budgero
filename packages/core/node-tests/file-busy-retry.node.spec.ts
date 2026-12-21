import { describe, expect, it, vi } from 'vitest';
import { retryWhileFileBusy } from '../src/database/web-adapter';

const failure = (name: string) => Object.assign(new Error(name), { name });

describe('retryWhileFileBusy', () => {
  it.each(['NoModificationAllowedError', 'InvalidStateError', 'NotReadableError'])(
    'tries again after %s',
    async (name) => {
      const write = vi.fn().mockRejectedValueOnce(failure(name)).mockResolvedValue(undefined);
      await retryWhileFileBusy(write, [0, 0]);
      expect(write).toHaveBeenCalledTimes(2);
    }
  );

  it('gives up after the last delay', async () => {
    const write = vi.fn().mockRejectedValue(failure('NotReadableError'));
    await expect(retryWhileFileBusy(write, [0, 0])).rejects.toThrow('NotReadableError');
    expect(write).toHaveBeenCalledTimes(3);
  });

  it('does not repeat other failures', async () => {
    const write = vi.fn().mockRejectedValue(failure('QuotaExceededError'));
    await expect(retryWhileFileBusy(write, [0, 0])).rejects.toThrow('QuotaExceededError');
    expect(write).toHaveBeenCalledTimes(1);
  });
});
