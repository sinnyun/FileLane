import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { get } from 'idb-keyval';
import { LibraryWorkspace } from './components/LibraryWorkspace';

vi.mock('idb-keyval', () => ({ get: vi.fn(), set: vi.fn(async () => {}) }));
import { ProjectListCover, projectCoverUrls } from './components/ProjectListCover';
import type { Project } from './types';

const base: Project = {
  name: '20261123 Design', path: 'D:/Fixture/Design', scanned: 1, cover: '',
  files: [], summary: '', projectType: '', tags: [], checked: '', fileTags: {}, searches: [],
};

afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks(); });

describe('project list cached covers', () => {
  it('uses the same cover candidates as project cards and displays a genuine loaded thumbnail', () => {
    const kernel = new FrontendKernel();
    const invoke = vi.spyOn(kernel.bridge, 'invoke');
    const project: Project = {
      ...base,
      cover: 'KV.jpg',
      originalCover: 'KV.jpg',
      coverFile: 'cover.jpg',
      files: [{ relPath: 'KV.jpg', size: 300, mtimeMs: 2, cachedThumb: 'KV-thumb.jpg' }],
    };
    try {
      const candidates = projectCoverUrls(project, kernel.bridge);
      expect(candidates.length).toBe(3);
      const view = render(<ProjectListCover ctx={kernel.ctx} project={project} />);
      const image = view.container.querySelector('img')!;
      expect(image.getAttribute('src')).toBe(candidates[0]);
      expect(image.getAttribute('loading')).toBe('lazy');
      fireEvent.error(image);
      expect(view.container.querySelector('img')?.getAttribute('src')).toBe(candidates[1]);
      fireEvent.load(view.container.querySelector('img')!);
      expect(invoke).not.toHaveBeenCalled();
    } finally { kernel.dispose(); }
  });

  it('uses the standard folder placeholder without any directory or thumbnail request when cover metadata is missing or stale', () => {
    const kernel = new FrontendKernel();
    const invoke = vi.spyOn(kernel.bridge, 'invoke');
    try {
      const missing = render(<ProjectListCover ctx={kernel.ctx} project={base} />);
      expect(missing.container.querySelector('.lib-project-cover > svg')).not.toBeNull();
      expect(missing.container.querySelector('img')).toBeNull();
      expect(invoke).not.toHaveBeenCalled();

      const stale: Project = { ...base, cover: 'Old.jpg', originalCover: 'Old.jpg', coverFile: 'no-cover.jpg' };
      missing.rerender(<ProjectListCover ctx={kernel.ctx} project={stale} />);
      const candidates = projectCoverUrls(stale, kernel.bridge);
      for (const candidate of candidates) {
        const image = missing.container.querySelector('img')!;
        expect(image.getAttribute('src')).toBe(candidate);
        fireEvent.error(image);
      }
      expect(missing.container.querySelector('img')).toBeNull();
      expect(missing.container.querySelector('.lib-project-cover > svg')).not.toBeNull();
      expect(invoke).not.toHaveBeenCalled();
    } finally { kernel.dispose(); }
  });
});

describe('project detail navigation', () => {
  it('keeps cached cover rows, selection, dates, counts and project-only filtering together', async () => {
    const kernel = new FrontendKernel();
    const first: Project = {
      ...base, cover: 'KV.jpg', originalCover: 'KV.jpg', coverFile: 'row-cover.jpg',
      files: [{ relPath: 'KV.jpg', mtimeMs: 1, size: 10 }],
    };
    const second: Project = {
      ...base, name: '20270102 Campaign', path: 'D:/Fixture/Campaign', files: [],
    };
    localStorage.setItem('filelane.library.location', JSON.stringify({
      library: 'D:/Fixture', selected: first.path, detail: true,
    }));
    vi.mocked(get).mockResolvedValue({ libs: [{ path: 'D:/Fixture', name: 'Fixture', projects: [first, second] }] });
    try {
      const view = render(<LibraryWorkspace ctx={kernel.ctx} />);
      const row = (await view.findAllByTitle(first.name)).find(el => el instanceof HTMLButtonElement)!;
      const next = view.getAllByTitle(second.name).find(el => el instanceof HTMLButtonElement)!;
      expect(row.classList.contains('lib-project-list-row')).toBe(true);
      expect(row.querySelector('.lib-project-cover img')).not.toBeNull();
      expect(row.querySelector('.lib-proj-date')?.textContent).toBe('11/23');
      expect(row.querySelector('.lib-proj-meta-end small')?.textContent).toBe('1');
      expect(row.getAttribute('aria-pressed')).toBe('true');
      expect(next.querySelector('.lib-project-cover svg')).not.toBeNull();
      fireEvent.click(next);
      expect(next.getAttribute('aria-pressed')).toBe('true');
      expect(row.getAttribute('aria-pressed')).toBe('false');
      fireEvent.change(view.getByPlaceholderText('筛选项目名 / 标签…'), { target: { value: 'Campaign' } });
      expect(view.container.querySelector('.lib-project-list-row[title="20261123 Design"]')).toBeNull();
      expect(view.getAllByTitle(second.name).find(el => el instanceof HTMLButtonElement)?.getAttribute('aria-pressed')).toBe('true');
    } finally { kernel.dispose(); }
  });
});
