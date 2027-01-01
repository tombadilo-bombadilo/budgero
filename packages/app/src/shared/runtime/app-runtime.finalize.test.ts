import { expect, it, vi } from 'vitest';
import { AppRuntime } from './app-runtime';

/** finalizeOutOfBandMutation only touches save() and the coordinator. */
function setup() {
  const coordinator = {
    save: vi.fn(async () => undefined),
    reseedSyncStateFromServer: vi.fn(async () => ({})),
  };
  const runtime = Object.create(AppRuntime.prototype) as AppRuntime;
  Object.assign(runtime, { coordinator });
  return { runtime, coordinator };
}

it('keeps the log position after an import or a receipt', async () => {
  const { runtime, coordinator } = setup();
  await runtime.finalizeOutOfBandMutation({ uploadSnapshot: true });
  expect(coordinator.save).toHaveBeenCalledWith({ outOfBand: true });
  // Moving it to the end of the log would skip other devices' changes.
  expect(coordinator.reseedSyncStateFromServer).not.toHaveBeenCalled();
});

it('moves the log position only when a backup replaced the database', async () => {
  const { runtime, coordinator } = setup();
  await runtime.finalizeOutOfBandMutation({ uploadSnapshot: true, replacesDatabase: true });
  expect(coordinator.reseedSyncStateFromServer).toHaveBeenCalledOnce();
  // First the position, then the upload: the server refuses an older one.
  expect(coordinator.reseedSyncStateFromServer.mock.invocationCallOrder[0]).toBeLessThan(
    coordinator.save.mock.invocationCallOrder[0]
  );
});

it('reports derived data that was not published', async () => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  const { runtime, coordinator } = setup();
  expect(await runtime.publishDerivedData()).toBe(true);
  coordinator.save.mockRejectedValueOnce(new Error('newer snapshot'));
  expect(await runtime.publishDerivedData()).toBe(false);
  expect(coordinator.save).toHaveBeenLastCalledWith({ outOfBand: true, failOnConflict: true });
});
