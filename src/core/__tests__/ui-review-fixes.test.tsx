import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { formatFileShortDate } from '@core/file-browser/logic/format';
import { FileThumbFallback } from '@core/file-browser/components/FileThumbFallback';
import { ProjectHomeView } from '@core/shell/ProjectHomeView';
import { StudioPanel } from '@core/shell/StudioPanel';
import { TitleBar } from '@core/shell/TitleBar';
import { FrontendKernel } from '@core/kernel';
import { resolveAccentColor } from '@plugins/ui-theme/logic/presets';

afterEach(cleanup);

describe('UI review regression fixes', () => {
  it('formats short file dates uniformly as YYYY-MM-DD and maps .tdraw format tone', () => {
    const sample = new Date(2026, 9, 27, 14, 30).getTime();
    expect(formatFileShortDate(sample)).toBe('2026-10-27');

    const { container } = render(<FileThumbFallback isDir={false} name="poster.tdraw" />);
    expect(container.querySelector('.fl-fmt-fallback--tdraw')).not.toBeNull();
    expect(container.textContent).toContain('TDRAW');
  });

  it('derives light-mode contrast-safe accents from dark swatch values while preserving dark accents', () => {
    expect(resolveAccentColor('#5b8cff', '#1d4ed8', 'light')).toBe('#1d4ed8');
    expect(resolveAccentColor('#34d399', '#1d4ed8', 'light')).toBe('#047857');
    expect(resolveAccentColor('#5b8cff', '#5b8cff', 'dark')).toBe('#5b8cff');
  });

  it('places the primary CTA inside ProjectHomeView empty state without mispointing to top-right', () => {
    render(
      <ProjectHomeView
        projects={[]}
        openProjectIds={new Set()}
        onOpenProject={() => {}}
        onCreateFromPicker={() => {}}
        onRenameProject={() => {}}
        onTogglePinProject={() => {}}
        onRemoveProject={() => {}}
      />,
    );
    const home = screen.getByTestId('project-home-view');
    expect(home.textContent).not.toContain('右上角');
    const buttons = within(home).getAllByRole('button', { name: '新建 / 打开项目' });
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.closest('.fl-project-home-empty')).not.toBeNull();
  });

  it('omits redundant panel header when StudioPanel is embedded in Studio tabs', () => {
    const kernel = new FrontendKernel();
    const { container } = render(
      <StudioPanel
        ctx={kernel.ctx}
        panelId="test-studio"
        ariaLabel="模板建项"
        header={<div>重复标题</div>}
        initialSize={{ width: 640, height: 480 }}
        onClose={() => {}}
        embedded
      >
        <div>工作台正文</div>
      </StudioPanel>,
    );
    expect(container.querySelector('.fl-studio-panel-header')).toBeNull();
    expect(screen.getByText('工作台正文')).toBeVisible();
  });

  it('includes Ctrl + K in shortcuts help and separates archive workflow notes from kbd', () => {
    render(<TitleBar />);
    fireEvent.click(screen.getByRole('button', { name: '快捷键与工作流说明' }));
    const dialog = screen.getByRole('dialog', { name: '快捷键与工作流说明' });
    expect(within(dialog).getByText('Ctrl + K')).toBeVisible();
    expect(within(dialog).getByText('归档工作流说明')).toBeVisible();
    const kbds = Array.from(dialog.querySelectorAll('kbd')).map((el) => el.textContent);
    expect(kbds).toContain('Ctrl + K');
    expect(kbds.some((text) => text?.includes('只读挂载'))).toBe(false);
  });
});
