import { ShieldIcon } from '@shared/icons';
import { useEffect, useState } from 'react';
import type { Context } from 'cordis';
import { IPC_COMMANDS, type AdminModeStatus } from '@shared/protocol';

export function AdminModeSettings({ ctx }: { ctx: Context }) {
  const desktop = ctx.bridge.isTauri();
  const [status, setStatus] = useState<AdminModeStatus>();
  const [busy, setBusy] = useState(desktop);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void ctx.bridge.invoke(IPC_COMMANDS.HOST_GET_ADMIN_MODE, undefined)
      .then((value) => { if (active) setStatus(value); })
      .catch((cause) => { if (active) setError('无法读取程序权限：' + String(cause)); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [ctx, desktop]);

  async function save(enabled: boolean) {
    if (busy || !status?.supported) return;
    setBusy(true);
    setError('');
    try {
      const saved = await ctx.bridge.invoke(IPC_COMMANDS.HOST_SET_ADMIN_MODE, { enabled });
      setStatus(saved);
      if (saved.enabled !== enabled) setError('未能保存所选启动方式。');
    } catch (cause) {
      setError('无法保存启动方式：' + String(cause));
      // A failed IPC response might follow a successful write; do not claim either outcome.
      setStatus(undefined);
      try {
        setStatus(await ctx.bridge.invoke(IPC_COMMANDS.HOST_GET_ADMIN_MODE, undefined));
      } catch { /* leave preference unavailable, rather than guessing */ }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fl-settings-tools-panel">
      <label className="fl-setting">
        <span className="fl-settings-field-label"><ShieldIcon size={14} aria-hidden="true" /> 以管理员身份运行程序</span>
        <input
          type="checkbox"
          checked={status?.enabled === true}
          disabled={!desktop || busy || !status?.supported}
          onChange={(e) => void save(e.target.checked)}
        />
      </label>
      <p className="fl-settings-note">
        默认关闭。此选项适用于整个 FileLane，不仅是项目库。保存后下次正常启动正式版生效，不会立即重启程序。
      </p>
      {!desktop ? (
        <p role="status">仅支持 Windows 桌面端。</p>
      ) : (
        <>
          <p role="status">
            {status ? `当前进程：${status.currentElevated ? '管理员权限' : '普通权限'}` : '当前进程：权限状态未取得'}
          </p>
          <p role="status">
            {busy ? '正在读取或保存程序启动方式…' : status
              ? !status.supported ? (status.unavailableReason || '当前位置不支持此设置。')
                : status.enabled !== status.currentElevated
                  ? status.unavailableReason
                    ? `启动偏好已保存：${status.enabled ? '管理员' : '普通'}模式 · 请使用正式版重启生效`
                    : `启动偏好已保存 · 待重启（下次以${status.enabled ? '管理员' : '普通'}身份启动）`
                  : `启动偏好：${status.enabled ? '管理员模式' : '普通模式'}`
              : '启动偏好暂不可用。请重新打开设置后重试。'}
          </p>
          {status?.supported && status.unavailableReason && <p className="fl-settings-note">{status.unavailableReason}</p>}
          {status?.startupError && <p role="alert">{status.startupError}</p>}
          {error && <p role="alert">{error}</p>}
        </>
      )}
      <p className="fl-settings-note">
        开启后整个程序拥有更高权限，所调用的外部程序或归档工具也可能继承这些权限。请只对受信任的本机软件、工具开启。Windows 仍可能在启动时请求一次管理员授权；取消授权后不会反复弹窗。Windows 资源管理器与不同权限级别的 FileLane 之间拖放文件可能受限制。
      </p>
      <p className="fl-settings-note">
        建议仅在确需管理员权限时开启。关闭后请退出并重新正常启动程序，恢复普通权限。
      </p>
    </div>
  );
}
