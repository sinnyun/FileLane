import { afterEach, expect, it, vi } from 'vitest';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { runUpdate, state } from './update';

vi.mock('@tauri-apps/plugin-updater', () => ({ check: vi.fn() }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function offer(
  accept: boolean,
  url = 'https://api.github.com/repos/sinnyun/FileLane/releases/assets/123',
) {
  vi.spyOn(window, 'confirm').mockReturnValue(accept);
  const update = {
    version: '1.0.0',
    rawJson: { url },
    close: vi.fn(),
    downloadAndInstall: vi.fn(),
  };
  vi.mocked(check).mockResolvedValueOnce(update as unknown as Update);
  return update;
}

it('checks once for rapid clicks and releases a declined update', async () => {
  const update = offer(false);
  await Promise.all([runUpdate('test'), runUpdate('test')]);
  expect(check).toHaveBeenCalledTimes(1);
  expect(update.downloadAndInstall).not.toHaveBeenCalled();
  expect(update.close).toHaveBeenCalledOnce();
  expect(state.busy).toBe(false);
});

it('requests binary data only after confirmation', async () => {
  const update = offer(true);
  await runUpdate('test');
  expect(update.downloadAndInstall).toHaveBeenCalledWith(undefined, {
    headers: { authorization: 'Bearer test', accept: 'application/octet-stream' },
  });
  expect(update.close).toHaveBeenCalledOnce();
});

it('refuses to forward credentials outside FileLane releases', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const update = offer(true, 'https://example.org/file.exe');
  await runUpdate('test');
  expect(update.downloadAndInstall).not.toHaveBeenCalled();
  expect(update.close).toHaveBeenCalledOnce();
  expect(state.busy).toBe(false);
});

it('reports that the installed version is current', async () => {
  vi.mocked(check).mockResolvedValueOnce(null);
  await runUpdate('test');
  expect(state.message).toBe('已是最新版本');
});
