import { describe, expect, it, vi } from 'vitest';
import { openPaddleCheckout } from './paddle';

describe('openPaddleCheckout', () => {
  it('initializes Paddle.js once for the sandbox and opens the transaction', async () => {
    const paddle = {
      Environment: { set: vi.fn() },
      Initialize: vi.fn(),
      Update: vi.fn(),
      Checkout: { open: vi.fn(), close: vi.fn() },
    };
    window.Paddle = paddle;
    const config = { clientToken: 'test_token', environment: 'sandbox' as const };

    await openPaddleCheckout(config, 'txn_1');
    await openPaddleCheckout(config, 'txn_2');

    expect(paddle.Environment.set).toHaveBeenCalledWith('sandbox');
    expect(paddle.Initialize).toHaveBeenCalledTimes(1);
    expect(paddle.Initialize).toHaveBeenCalledWith(
      expect.objectContaining({ token: 'test_token' })
    );
    expect(paddle.Checkout.open).toHaveBeenLastCalledWith(
      expect.objectContaining({
        transactionId: 'txn_2',
        settings: expect.objectContaining({
          displayMode: 'overlay',
          successUrl: `${window.location.origin}/subscription/success`,
        }),
      })
    );
  });
});
