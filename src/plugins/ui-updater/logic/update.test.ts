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
  url = 'https://github.com/sinnyun/FileLane/releases/download/v1.0.0/FileLane_1.0.0_x64-setup.exe',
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
  await Promise.all([runUpdate(), runUpdate()]);
  expect(check).toHaveBeenCalledTimes(1);
  expect(update.downloadAndInstall).not.toHaveBeenCalled();
  expect(update.close).toHaveBeenCalledOnce();
  expect(state.busy).toBe(false);
});

it('requests binary data only after confirmation', async () => {
  const update = offer(true);
  await runUpdate();
  expect(update.downloadAndInstall).toHaveBeenCalledOnce();
  expect(update.close).toHaveBeenCalledOnce();
});

it('refuses to download outside FileLane releases', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const update = offer(true, 'https://example.org/file.exe');
  await runUpdate();
  expect(update.downloadAndInstall).not.toHaveBeenCalled();
  expect(update.close).toHaveBeenCalledOnce();
  expect(state.busy).toBe(false);
});

it('reports that the installed version is current', async () => {
  vi.mocked(check).mockResolvedValueOnce(null);
  await runUpdate();
  expect(state.message).toBe('已是最新版本');
});
