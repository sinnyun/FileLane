import type { Context } from 'cordis';
import { ExternalLinkIcon } from '@shared/icons';

export function AppManagerSettingsEntry({ ctx }: { ctx: Context }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-1 text-xs">
      <p className="m-0 min-w-0 flex-1 leading-relaxed text-muted-foreground">
        在独立可收起工具窗中管理内置工具（zpaqfranz、WinFsp、TraceDraw）与外部软件的安装、更新、下载目录和 GitHub 镜像。
      </p>
      <button
        type="button"
        onClick={() => ctx.apps?.openPanel()}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-primary bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
      >
        <ExternalLinkIcon size={13} aria-hidden="true" />
        <span>打开应用与工具管理</span>
      </button>
    </div>
  );
}
