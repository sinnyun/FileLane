import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(process.cwd());
const SRC_ROOT = path.join(REPO_ROOT, 'src');
const CORE_ROOT = path.join(SRC_ROOT, 'core');
const SHARED_ROOT = path.join(SRC_ROOT, 'shared');
const PLUGINS_ROOT = path.join(SRC_ROOT, 'plugins');
const TAURI_CORE_ROOT = path.join(REPO_ROOT, 'src-tauri', 'src', 'core');
const TAURI_SHARED_ROOT = path.join(REPO_ROOT, 'src-tauri', 'src', 'shared');

const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs']);
const PLUGIN_NAME_PATTERN = /^(workspace|feature|ui)-[a-z0-9-]+$/;
const REQUIRED_PLUGIN_FILES = ['manifest.ts', 'index.ts', 'types.ts'];
const REQUIRED_PLUGIN_DIRS = ['components', 'logic'];

function toPosix(filePath: string): string {
  return filePath.split(path.sep).join('/');
}

function listFilesRecursive(dir: string, options?: { skipTests?: boolean; exts?: Set<string> }): string[] {
  if (!fs.existsSync(dir)) {
    return [];
  }
  const results: string[] = [];
  const skipTests = options?.skipTests ?? false;
  const exts = options?.exts;

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (skipTests && entry.isDirectory() && entry.name === '__tests__') {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(fullPath, options));
    } else if (entry.isFile()) {
      if (!exts || exts.has(path.extname(entry.name))) {
        results.push(fullPath);
      }
    }
  }
  return results;
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function extractImportSpecifiers(source: string): string[] {
  const cleaned = stripComments(source);
  const specifiers: string[] = [];

  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];

  for (const pattern of patterns) {
    let match: RegExpExecArray | null = pattern.exec(cleaned);
    while (match !== null) {
      const specifier = match[1];
      if (specifier) {
        specifiers.push(specifier);
      }
      match = pattern.exec(cleaned);
    }
  }

  return specifiers;
}

function getPluginDirectories(): string[] {
  if (!fs.existsSync(PLUGINS_ROOT)) {
    return [];
  }
  return fs
    .readdirSync(PLUGINS_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== '__tests__')
    .map((entry) => entry.name)
    .sort();
}

describe('architecture guard', () => {
  it('ensures src/core and src/shared never import plugins or @xyflow/react', () => {
    const coreFiles = listFilesRecursive(CORE_ROOT, { skipTests: true, exts: CODE_EXTENSIONS });
    const sharedFiles = listFilesRecursive(SHARED_ROOT, { skipTests: true, exts: CODE_EXTENSIONS });
    const files = [...coreFiles, ...sharedFiles];

    const violations: string[] = [];
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8');
      const specifiers = extractImportSpecifiers(source);
      const relFile = toPosix(path.relative(REPO_ROOT, file));

      for (const spec of specifiers) {
        const isPluginRef =
          spec === '@plugins' ||
          spec.startsWith('@plugins/') ||
          spec === '../plugins' ||
          spec.startsWith('../plugins/') ||
          spec.includes('/plugins/');
        const isXyflowRef = spec === '@xyflow/react' || spec.startsWith('@xyflow/react/');

        if (isPluginRef || isXyflowRef) {
          violations.push(`${relFile} -> ${spec}`);
        }
      }
    }

    expect(files.length).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });

  it('ensures no plugin imports from another plugin', () => {
    const pluginDirs = getPluginDirectories();
    const violations: string[] = [];

    for (const pluginName of pluginDirs) {
      const pluginRoot = path.join(PLUGINS_ROOT, pluginName);
      const files = listFilesRecursive(pluginRoot, { skipTests: true, exts: CODE_EXTENSIONS });

      for (const file of files) {
        const source = fs.readFileSync(file, 'utf8');
        const specifiers = extractImportSpecifiers(source);
        const relFile = toPosix(path.relative(REPO_ROOT, file));

        for (const spec of specifiers) {
          if (spec.startsWith('@plugins/')) {
            const target = spec.slice('@plugins/'.length).split('/')[0];
            if (target && target !== pluginName) {
              violations.push(`${relFile} -> ${spec}`);
            }
          } else if (spec.startsWith('.')) {
            const resolved = path.resolve(path.dirname(file), spec);
            const relToPlugins = toPosix(path.relative(PLUGINS_ROOT, resolved));
            if (!relToPlugins.startsWith('..') && relToPlugins !== '') {
              const target = relToPlugins.split('/')[0];
              if (target && target !== pluginName) {
                violations.push(`${relFile} -> ${spec}`);
              }
            }
          }
        }
      }
    }

    expect(pluginDirs.length).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });

  it('ensures feature-* and ui-* plugins never import @xyflow/react', () => {
    const pluginDirs = getPluginDirectories().filter(
      (name) => name.startsWith('feature-') || name.startsWith('ui-'),
    );
    const violations: string[] = [];

    for (const pluginName of pluginDirs) {
      const pluginRoot = path.join(PLUGINS_ROOT, pluginName);
      const files = listFilesRecursive(pluginRoot, { skipTests: true, exts: CODE_EXTENSIONS });

      for (const file of files) {
        const source = fs.readFileSync(file, 'utf8');
        const specifiers = extractImportSpecifiers(source);
        const relFile = toPosix(path.relative(REPO_ROOT, file));

        for (const spec of specifiers) {
          if (spec === '@xyflow/react' || spec.startsWith('@xyflow/react/')) {
            violations.push(`${relFile} -> ${spec}`);
          }
        }
      }
    }

    expect(pluginDirs.length).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });

  it('ensures src-tauri/src/core and src-tauri/src/shared have zero crate::plugins references', () => {
    const rustExts = new Set(['.rs']);
    const files = [
      ...listFilesRecursive(TAURI_CORE_ROOT, { exts: rustExts }),
      ...listFilesRecursive(TAURI_SHARED_ROOT, { exts: rustExts }),
    ];

    const violations: string[] = [];
    for (const file of files) {
      const source = stripComments(fs.readFileSync(file, 'utf8'));
      const relFile = toPosix(path.relative(REPO_ROOT, file));
      if (/\bcrate::plugins\b/.test(source)) {
        violations.push(relFile);
      }
    }

    expect(files.length).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });

  it('validates naming and required structure of every plugin directory', () => {
    const entries = fs.readdirSync(PLUGINS_ROOT, { withFileTypes: true });
    const violations: string[] = [];

    for (const entry of entries) {
      if (entry.name === 'registry.ts' || entry.name === '__tests__') {
        continue;
      }
      if (!entry.isDirectory()) {
        violations.push(`Unexpected non-directory entry in src/plugins: ${entry.name}`);
        continue;
      }
      if (!PLUGIN_NAME_PATTERN.test(entry.name)) {
        violations.push(`Plugin directory does not match naming pattern: ${entry.name}`);
        continue;
      }

      const pluginRoot = path.join(PLUGINS_ROOT, entry.name);
      for (const reqFile of REQUIRED_PLUGIN_FILES) {
        const filePath = path.join(pluginRoot, reqFile);
        if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
          violations.push(`${entry.name} is missing required file: ${reqFile}`);
        }
      }
      for (const reqDir of REQUIRED_PLUGIN_DIRS) {
        const dirPath = path.join(pluginRoot, reqDir);
        if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
          violations.push(`${entry.name} is missing required directory: ${reqDir}/`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('ensures no plugin bypasses BridgeService by importing @tauri-apps/api/core', () => {
    const pluginDirs = getPluginDirectories();
    const violations: string[] = [];

    for (const pluginName of pluginDirs) {
      const pluginRoot = path.join(PLUGINS_ROOT, pluginName);
      const files = listFilesRecursive(pluginRoot, { skipTests: true, exts: CODE_EXTENSIONS })
        .filter((f) => !/\.(test|spec)\.[cm]?[jt]sx?$/.test(f));

      for (const file of files) {
        const source = fs.readFileSync(file, 'utf8');
        const specifiers = extractImportSpecifiers(source);
        const relFile = toPosix(path.relative(REPO_ROOT, file));
        for (const spec of specifiers) {
          if (spec === '@tauri-apps/api/core' || spec.startsWith('@tauri-apps/api/core/')) {
            violations.push(`${relFile} -> ${spec}`);
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('ensures src-tauri/src/lib.rs only exposes ipc_invoke in generate_handler!', () => {
    const libRs = path.join(REPO_ROOT, 'src-tauri', 'src', 'lib.rs');
    const source = stripComments(fs.readFileSync(libRs, 'utf8'));
    const match = source.match(/tauri::generate_handler!\s*\[\s*([\s\S]*?)\s*\]/);
    expect(match).not.toBeNull();
    const handlers = (match?.[1] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    expect(handlers).toEqual(['ipc_invoke']);
  });

  it('enforces win_path::to_os_path boundary before Windows Shell/COM rf_win path APIs', () => {
    const rustFiles = listFilesRecursive(path.join(REPO_ROOT, 'src-tauri', 'src'), {
      exts: new Set(['.rs']),
    });
    // Windows Shell/COM APIs that reject forward slashes ('/') or duplicate separators.
    const shellApiPattern =
      /\brf_win::(?:thumbs|ctxmenu|fileops|openwith|clipboard|dnd)::/;
    const violations: string[] = [];

    for (const file of rustFiles) {
      const relFile = toPosix(path.relative(REPO_ROOT, file));
      if (relFile.endsWith('/win_path.rs')) {
        continue;
      }
      const source = stripComments(fs.readFileSync(file, 'utf8'));
      if (shellApiPattern.test(source) && !source.includes('win_path::to_os_path')) {
        violations.push(`${relFile}: calls Windows Shell rf_win API without win_path::to_os_path`);
      }
    }

    expect(violations).toEqual([]);
  });
});
describe('shared workspace and icon boundaries', () => {
  it('keeps workspace chrome in WorkspaceFrame and plugin UI in the shared outlets', () => {
    const views = [
      'core/browser-workspace/components/BrowserWorkspace.tsx',
      'core/shell/AppShell.tsx',
      'plugins/workspace-library/components/LibraryWorkspace.tsx',
      'plugins/feature-public-archive/components/ArchiveWorkspace.tsx',
    ];
    for (const view of views) {
      const source = fs.readFileSync(path.join(SRC_ROOT, view), 'utf8');
      expect(source.match(/<WorkspaceFrame\b/g), view).toHaveLength(1);
      expect(source.match(/<RailToggle\b/g), view).toHaveLength(2);
      expect(source, view).not.toMatch(/<Splitter\b|<ToastHost\b|\.omniModals\.map\(/);
    }
    const violations: string[] = [];
    for (const file of listFilesRecursive(SRC_ROOT, { skipTests: true, exts: CODE_EXTENSIONS })) {
      const rel = toPosix(path.relative(SRC_ROOT, file));
      if (/\.(test|spec)\./.test(rel) || rel === 'core/shell/WorkspaceFrame.tsx') continue;
      const source = fs.readFileSync(file, 'utf8');
      if (/className=["']fl-(?:topbar|statusbar|bw-commandbar|bw-body|body)["']|<Splitter\s+side=["'](?:left|right)["']/.test(source)) violations.push(rel);
    }
    expect(violations, 'Use WorkspaceFrame and registerWorkspaceContribution').toEqual([]);
  });

  it('routes UI icons through @shared/icons and rejects text glyphs and custom SVG controls', () => {
    const violations: string[] = [];
    for (const file of listFilesRecursive(SRC_ROOT, { skipTests: true, exts: CODE_EXTENSIONS })) {
      const rel = toPosix(path.relative(SRC_ROOT, file));
      if (/\.(test|spec)\./.test(rel) || rel === 'shared/icons.ts') continue;
      const source = fs.readFileSync(file, 'utf8');
      for (const spec of extractImportSpecifiers(source)) {
        if (rel === 'shared/iconTheme.ts' && spec === 'kubai-icons-react') continue;
        if (/^(?:kubai-icons(?:-react)?|lucide(?:-react)?|react-icons|@heroicons|@tabler\/icons-react|@fortawesome|@phosphor-icons)(?:\/|$)/.test(spec)) violations.push(rel+' imports '+spec);
      }
      if (!rel.endsWith('tsx')) continue;
      for (const [index, line] of source.split('\n').entries()) {
        // The remaining SVGs depict actual graph edges and a dash pattern sample.
        if (/<svg\b/.test(line) && !line.includes('className="fl-wb-rel-svg"') && !rel.endsWith('/EdgeAppearanceToolbar.tsx')) violations.push(rel+' SVG line '+(index+1));
        if (/closeLabel\s*=\s*['"]×|[⌃⌄▾▴▸▲▼▶◀☰★☆✓✕❚＋↻🔒🔓⚠🛡]|>\s*[×^+‹›]\s*<|^\s*[×^+‹›]\s*$|['"]\s*[↑↓▾▸⌃⌄^]\s*['"]/u.test(line)) violations.push(rel+' glyph line '+(index+1));
      }
    }
    expect(violations, 'Use a Kubai component from @shared/icons').toEqual([]);
  });
});
