import { BUILTIN_FRONTEND_PLUGINS } from '@plugins/registry';
import { Inject } from 'cordis';
import fs from 'node:fs';
import path from 'node:path';
import * as ts from 'typescript/ast';
import { API } from 'typescript/sync';
import { afterAll, expect, it } from 'vitest';
const api = new API();
afterAll(() => api.close());

const app = 'src/App.tsx';
const kernel = 'src/core/kernel/kernel.ts';
const registry = 'src/plugins/registry.ts';
const pluginRoot = 'src/plugins/';

// Existing modal, drag and editing shortcuts. No new global handlers outside UIService.
// Budget by source and handler, not line number. Decrease when migrating a handler.
const legacyKeys: Record<string, number> = {
  'core/file-tools/FileContextMenu.tsx:handleKeyDown': 1,
  'core/shell/AddItemModal.tsx:handleKeyDown': 1,
  'core/shell/ContextMenu.tsx:handleKeyDown': 1,
  'core/shell/PluginManagerModal.tsx:onKeyDown': 1,
  'core/shell/QuickLookWindow.tsx:onKeyDown': 1,
  'plugins/feature-canvas-profile/components/WireDropPopup.tsx:onKeyDown': 1,
  'plugins/feature-flow-assist/logic/keyboard.ts:onKeyDown': 1,
  'plugins/feature-project-intelligence/components/ProjectCanvasLayer.tsx:escape': 1,
  'plugins/feature-project-intelligence/index.ts:handleKeyDown': 1,
  'plugins/feature-web-host-bridge/components/WebQuickLookModal.tsx:onKeyDown': 1,
  'plugins/ui-dialogs/components/RenameModal.tsx:handleKeyDown': 2,
  'plugins/ui-quicklook/components/LightboxModal.tsx:onKey': 1,
  'plugins/ui-quicklook/index.ts:handleKeyDown': 1,
  'plugins/workspace-reactflow/components/QuickPeekPopover.tsx:onKey': 1,
  'plugins/workspace-reactflow/components/ReactFlowWorkspace.tsx:onKey': 1,
  'plugins/workspace-reactflow/components/useDragCancellation.ts:onKeyDown': 1,
  'plugins/workspace-reactflow/components/useHybridOverview.tsx:keyboard': 1,
  'plugins/workspace-reactflow/components/useWorkspaceActions.ts:onKeyDown': 1,
};

function literal(node: ts.Node | undefined) {
  return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : undefined;
}

function scan(file: string, source: string) {
  const lease = api.createSourceFile(file, source);
  const ast = lease.sourceFile;
  const errors: string[] = [];
  const reads = new Map<string, number>();
  const provides = new Set<string>();

  const keys = { ...legacyKeys };
  const owner = file.startsWith(pluginRoot) ? file.split('/')[2] : undefined;
  let contextCount = 0;
  let kernelCount = 0;
  let mounts = 0;
  let discovery = 0;
  const roots = new Set(['Context', 'FrontendKernel']);
  const line = (node: ts.Node) => ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
  const fail = (node: ts.Node, message: string) =>
    errors.push(file + ':' + line(node) + ' ' + message);
  let registrations = 0;
  function checkImport(node: ts.Node, spec: string | undefined) {
    if (!spec) {
      fail(node, 'Use a literal module path. Plugin discovery belongs to registry.ts');
      return;
    }
    const resolved = path.posix.normalize(
      spec
        .split(/[?#]/)[0]
        .replace(/^@plugins\//, pluginRoot)
        .replace(/^\/src\//, 'src/'),
    );
    const target = spec.startsWith('.')
      ? path.posix.join(path.posix.dirname(file), resolved)
      : resolved;
    // Global radius overrides must load after index.css. This exception is CSS only.
    if (file === 'src/main.tsx' && spec === './plugins/ui-theme/theme-radius.css') return;
    if (target.startsWith(pluginRoot)) {
      const dest = target.slice(pluginRoot.length).split('/')[0];
      if (
        !(owner === dest && file !== registry) &&
        !(file === app && /^registry(\.ts)?$/.test(dest))
      )
        fail(node, 'Use a Cordis service instead of importing ' + spec);
    }
    if (/^@cordisjs\/loader|^cordis\/cli/.test(spec)) fail(node, 'Use the WebView plugin registry');
  }
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) checkImport(node, literal(node.moduleSpecifier));
      const bindings = ts.isImportDeclaration(node) && node.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings))
        for (const item of bindings.elements) {
          if (roots.has(item.propertyName?.text ?? item.name.text)) roots.add(item.name.text);
        }
    }
    if (ts.isNewExpression(node)) {
      const name = node.expression.getText(ast).split('.').at(-1)!;
      if (name === 'Context') contextCount++;
      if (name === 'FrontendKernel') kernelCount++;
      if (
        roots.has(name) &&
        !(file === kernel && name === 'Context') &&
        !(file === app && name === 'FrontendKernel')
      )
        fail(node, 'Do not create a second Cordis root or kernel');
    }
    if (
      ts.isIdentifier(node) &&
      (file === kernel ||
        file === registry ||
        file === app ||
        (!!owner && file.endsWith('/index.ts'))) &&
      ['topologicalSort', 'activateRecord', 'deactivateRecord', 'customDisposer'].includes(
        node.text,
      )
    )
      fail(node, 'Use Cordis inject, effects and disposal instead of a second scheduler');
    if (
      ts.isPropertyAccessExpression(node) &&
      node.name.text === 'dependencies' &&
      node.expression.getText(ast).endsWith('manifest')
    )
      fail(node, 'Use inject instead of plugin-ID dependencies');
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      checkImport(node, literal(node.argument.literal));
    if (ts.isCallExpression(node)) {
      const expr = node.expression;
      const arg = node.arguments[0];
      if (expr.kind === ts.SyntaxKind.ImportKeyword || expr.getText(ast) === 'require')
        checkImport(node, literal(arg));
      if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) {
        const receiver = expr.expression.getText(ast);
        const method = ts.isPropertyAccessExpression(expr)
          ? expr.name.text
          : literal(expr.argumentExpression);
        if (
          method === 'glob' &&
          receiver === 'import.meta' &&
          file !== registry &&
          (!literal(arg) ||
            arg.getText(ast).includes('plugins') ||
            (owner && arg.getText(ast).includes('..')))
        )
          fail(node, 'Use registry.ts for plugin discovery');
        if (method === 'glob' && receiver === 'import.meta' && file === registry) discovery++;
        if (method === 'plugin') mounts++;
        if (
          receiver.endsWith('.registry') &&
          ['delete', 'set', 'clear', 'plugin'].includes(method ?? '') &&
          file !== kernel
        )
          fail(node, 'Do not mutate the Cordis registry');
        if (
          owner &&
          ['ctx', 'ctx.root'].includes(receiver) &&
          ['start', 'stop'].includes(method ?? '')
        )
          fail(node, 'The host owns the root lifecycle');
        if (method === 'registerPlugin') {
          registrations++;
          const loop = ts.findAncestor(node, ts.isForOfStatement);
          if (
            file !== app ||
            !loop ||
            loop.expression.getText(ast) !== 'BUILTIN_FRONTEND_PLUGINS' ||
            !ts.isVariableDeclarationList(loop.initializer) ||
            arg?.getText(ast) !== loop.initializer.declarations[0]?.name.getText(ast)
          )
            fail(node, 'Only App may mount the auto-discovered catalog');
        }
        if (
          (method === 'enablePlugin' || method === 'disablePlugin') &&
          file !== 'src/core/shell/PluginManagerModal.tsx'
        )
          fail(node, 'Use service injection instead of toggling other plugins');
        if (
          file !== kernel &&
          (method === 'plugin' ||
            (method === 'apply' &&
              (arg?.getText(ast) === 'ctx' || /plugin|definition/i.test(receiver))))
        )
          fail(
            node,
            'Use the plugin entry point or ctx.inject, never invoke plugin.apply directly',
          );
        if (
          method === 'addEventListener' &&
          ['window', 'document', 'globalThis'].includes(receiver) &&
          /^key(down|up|press)$/.test(literal(arg) ?? '') &&
          file !== 'src/core/services/ui.service.ts'
        ) {
          const key = file.slice(4) + ':' + node.arguments[1]?.getText(ast);
          if (receiver !== 'window' || literal(arg) !== 'keydown' || !(keys[key] > 0))
            fail(node, 'Register global shortcuts with ctx.ui.registerCommand');
          else keys[key]--;
        }
        if (owner && receiver === 'ctx' && ['get', 'set', 'provide'].includes(method ?? '')) {
          const key = literal(arg);
          if (!key) fail(node, 'Use a literal service key');
          else if (method === 'get') reads.set(key, line(node));
          else if (method === 'set') provides.add(key);
        }
        if (
          owner &&
          method?.startsWith('register') &&
          ts.isExpressionStatement(node.parent) &&
          receiver.startsWith('ctx.')
        )
          fail(node, 'Keep the registration disposer in ctx.effect');
      }
    }
    if (
      owner &&
      ts.isPropertyAccessExpression(node) &&
      node.expression.getText(ast) === 'ctx' &&
      ['bridge', 'canvasState', 'ui', 'workspace', 'tasks', 'assist'].includes(node.name.text)
    )
      reads.set(node.name.text, line(node));
    node.forEachChild(visit);
  }
  try {
    visit(ast);
    if (file === registry && discovery !== 1)
      fail(ast, 'Expected Vite auto-discovery in the registry');
    if (file === kernel && (contextCount !== 1 || mounts !== 1))
      fail(ast, 'Expected a single root and Cordis mount site');
    if (file === app && (registrations !== 1 || kernelCount !== 1))
      fail(ast, 'Expected one catalog registration loop');
  } finally {
    lease.dispose();
  }
  return { file, errors, reads, provides, owner };
}

function checkServices(files: ReturnType<typeof scan>[]) {
  const errors: string[] = [];
  const known = new Map<string, Set<string>>();
  for (const plugin of BUILTIN_FRONTEND_PLUGINS) {
    known.set(plugin.manifest.id, new Set(Object.keys(Inject.resolve(plugin.inject))));
  }
  for (const { owner, provides } of files) {
    if (!owner) continue;
    const keys = known.get(owner) ?? new Set<string>();
    for (const key of provides) keys.add(key);
    known.set(owner, keys);
  }
  for (const { owner, file, reads } of files) {
    if (!owner) continue;
    for (const [key, line] of reads)
      if (!known.get(owner)?.has(key))
        errors.push(
          file + ':' + line + ' Declare service ' + key + ' in ' + owner + '/index.ts inject',
        );
  }
  return errors;
}

it('keeps production imports, registration and lifecycle inside the Cordis boundaries', () => {
  const errors: string[] = [];
  const files: ReturnType<typeof scan>[] = [];
  for (const raw of fs.readdirSync('src', { recursive: true, encoding: 'utf8' })) {
    const file = 'src/' + raw.replaceAll('\\', '/');
    if (!/\.[cm]?[jt]sx?$/.test(file) || /\/(__tests__|test)\/|\.(test|spec)\./.test(file))
      continue;
    const info = scan(file, fs.readFileSync(file, 'utf8'));
    files.push(info);
    errors.push(...info.errors);
  }
  expect([...errors, ...checkServices(files)]).toEqual([]);
}, 15_000); // Full-source AST scan can exceed 5s when all test workers run.

it.each([
  "import {Context as Root} from 'cordis'; new Root()",
  "import('../ui-theme/index')",
  "export * from '@plugins/ui-theme'",
  'kernel.registerPlugin(manual)',
  "ctx['plugin'](custom)",
  'ctx.root.stop()',
  'ctx.registry.delete(other)',
  'plugin.manifest.dependencies.map(start)',
  "type Shared = import('../ui-settings/types').Options",
  "import.meta.glob('../*/index.ts')",
  'other.apply(ctx)',
  "kernel.enablePlugin('ui-theme')",
  "window.addEventListener('keydown', handler)",
  'ctx.ui.registerCanvasView(view)',
  'function topologicalSort() {}',
])('blocks bypass: %s', (source) => {
  expect(scan('src/plugins/feature-example/index.ts', source).errors.length).toBeGreaterThan(0);
});

it('requires declared service reads and allows a plugin to read its own published service', () => {
  const entry = 'src/plugins/ui-inspector/index.ts';
  const use = scan(entry, "ctx.get('custom'); ctx.ui.getSnapshot()");
  expect(checkServices([use])).toHaveLength(1);
  expect(checkServices([scan(entry, "ctx.set('custom',{})"), use])).toEqual([]);
});

it('requires the discovery site and permits scoped Cordis extensions', () => {
  expect(scan(registry, 'export const manual = []').errors).toHaveLength(1);
  expect(
    scan(
      'src/plugins/feature-example/index.ts',
      "ctx.inject(['ui'],scope=>scope.effect(()=>scope.ui.registerCommand(cmd)))",
    ).errors,
  ).toEqual([]);
});
