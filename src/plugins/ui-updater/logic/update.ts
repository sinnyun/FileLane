import type { UpdateState } from '../types';
import { check } from '@tauri-apps/plugin-updater';

export const listeners = new Set<() => void>();
export let state: UpdateState = { busy: false, message: '' };

// Keep one operation alive even if the settings dialog is closed.
function report(message: string, busy = false) {
  state = { message, busy };
  listeners.forEach((notify) => notify());
}

export async function runUpdate(token: string) {
  if (state.busy) return;
  report('正在检查更新…', true);
  let installing = false;
  try {
    const authorization = 'Bearer ' + token.trim();
    const update = await check({
      timeout: 30000,
      headers: { authorization, accept: 'application/vnd.github.raw+json' },
    });
    if (!update) return report('已是最新版本');
    try {
      if (
        !window.confirm(
          `发现新版本 ${update.version}。安装将关闭 FileLane 并覆盖当前版本，请先保存工作。现在下载并安装吗？`,
        )
      ) {
        return report(`可更新至 ${update.version}`);
      }
      installing = true;
      report('正在下载并验证更新…', true);
      const url = update.rawJson.url;
      if (
        typeof url !== 'string' ||
        !/^https:\/\/api\.github\.com\/repos\/sinnyun\/FileLane\/releases\/assets\/\d+$/.test(
          url,
        ) ||
        'platforms' in update.rawJson
      )
        throw new Error('Unexpected asset');
      await update.downloadAndInstall(undefined, {
        headers: { authorization, accept: 'application/octet-stream' },
      });
      report('安装程序已启动');
    } finally {
      await update.close();
    }
  } catch (error) {
    console.error('FileLane updater', error);
    report(
      installing
        ? '下载、签名验证或安装失败，请稍后重试。'
        : '无法获取更新，请检查令牌权限和 GitHub 连接后重试。',
    );
  }
}
