import { QueryClient } from '@tanstack/react-query';
import { refetchQueriesFailedBeforeReady } from './useRefetchWhenServicesReady';

function notReady(): Error {
  return Object.assign(new Error('services not ready'), { name: 'ServicesNotReadyError' });
}

describe('refetchQueriesFailedBeforeReady', () => {
  it('reloads a list that gave up before the database was open', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let ready = false;
    const queryFn = vi.fn(async () => {
      if (!ready) throw notReady();
      return ['Monthly spending'];
    });
    await client.prefetchQuery({ queryKey: ['reports'], queryFn });
    expect(client.getQueryState(['reports'])?.status).toBe('error');

    ready = true;
    await refetchQueriesFailedBeforeReady(client);

    expect(client.getQueryData(['reports'])).toEqual(['Monthly spending']);
  });

  it('leaves queries that failed for other reasons alone', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const queryFn = vi.fn(async () => {
      throw new Error('real failure');
    });
    await client.prefetchQuery({ queryKey: ['other'], queryFn });
    queryFn.mockClear();

    await refetchQueriesFailedBeforeReady(client);
    expect(queryFn).not.toHaveBeenCalled();
  });
});
