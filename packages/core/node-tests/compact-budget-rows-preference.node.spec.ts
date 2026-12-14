import { describe, expect, it } from 'vitest';
import { DatabaseAdapter, NodeSqlJsAdapter, ServiceManager } from '../src';

describe('user_meta unified compact table rows preference', () => {
  it('defaults to compact rows and stays unified across budget and transaction tables', async () => {
    const adapter = await NodeSqlJsAdapter.create();
    const serviceManager = new ServiceManager();
    await serviceManager.initialize(adapter as DatabaseAdapter);
    const { userMeta } = serviceManager.getServices();

    expect(userMeta.getCompactBudgetRows()).toBe(true);
    expect(userMeta.getCompactTransactionRows()).toBe(true);

    userMeta.setCompactBudgetRows(false);
    expect(userMeta.getCompactBudgetRows()).toBe(false);
    expect(userMeta.getCompactTransactionRows()).toBe(false);

    userMeta.setCompactTransactionRows(true);
    expect(userMeta.getCompactBudgetRows()).toBe(true);
    expect(userMeta.getCompactTransactionRows()).toBe(true);
  });
});
