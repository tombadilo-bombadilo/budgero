import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  completionInput,
  readPendingOnboardingCompletion,
  saveOnboardingCompletion,
} from './onboarding-completion';

const noWait = () => Promise.resolve();

describe('saveOnboardingCompletion', () => {
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('sends the completion with the answer and keeps nothing once the server has it', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    await expect(
      saveOnboardingCompletion(send, 'user-1', { where_heard_about: 'reddit' }, noWait)
    ).resolves.toBe(true);
    expect(send).toHaveBeenCalledWith({
      status: 'completed',
      snoozed_until: null,
      where_heard_about: 'reddit',
    });
    expect(readPendingOnboardingCompletion('user-1')).toBeNull();
  });

  it('retries a failed save', async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error('401'))
      .mockRejectedValueOnce(new Error('401'))
      .mockResolvedValue(undefined);
    await expect(saveOnboardingCompletion(send, 'user-1', {}, noWait)).resolves.toBe(true);
    expect(send).toHaveBeenCalledTimes(3);
    expect(readPendingOnboardingCompletion('user-1')).toBeNull();
  });

  it('keeps the completion on the device when every try fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const send = vi.fn().mockRejectedValue(new Error('401'));
    await expect(
      saveOnboardingCompletion(send, 'user-1', { where_heard_about: 'youtube' }, noWait)
    ).resolves.toBe(false);
    expect(send).toHaveBeenCalledTimes(3);
    expect(readPendingOnboardingCompletion('user-1')).toEqual({ where_heard_about: 'youtube' });
    expect(readPendingOnboardingCompletion('user-2')).toBeNull();
  });
});

describe('completionInput', () => {
  it('sends a plain completion when nothing was kept', () => {
    expect(completionInput(null)).toEqual({ status: 'completed', snoozed_until: null });
  });

  it('keeps an empty answer, as the onboarding always sent one', () => {
    expect(completionInput({ where_heard_about: '' })).toEqual({
      status: 'completed',
      snoozed_until: null,
      where_heard_about: '',
    });
  });
});
