import { BUILTIN_FRONTEND_PLUGINS } from '@plugins/registry';
import { IPC_COMMANDS } from '@shared/protocol';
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
const extensionHost = 'src/plugins/feature-extension-host/logic/service.ts';
const registry = 'src/plugins/registry.ts';
const pluginRoot = 'src/plugins/';
const manager = 'src/core/shell/PluginManagerModal.tsx';

// A combined settings view reads snapshots and delegates to the existing writers.
// It must never independently persist the same preference via IPC.
const mutationOwners = new Map<string, string>([
  [IPC_COMMANDS.HOST_WRITE_PLUGINS_CONFIG, kernel],
  [IPC_COMMANDS.HOST_SET_BACKEND_PLUGIN, manager],
  [IPC_COMMANDS.EXTENSION_HOST_INSTALL, extensionHost],
  [IPC_COMMANDS.EXTENSION_HOST_INSTALL_REMOTE, extensionHost],
  [IPC_COMMANDS.EXTENSION_HOST_SET_ENABLED, extensionHost],
  [IPC_COMMANDS.EXTENSION_HOST_UNINSTALL, extensionHost],
]);
const serviceOwners = [
  ['ui', 'UIService', kernel],
  ['tasks', 'TaskService', kernel],
  ['assetMedia', 'AssetMediaService', kernel],
  ['bridge', 'BridgeService', kernel],
  ['workspace', 'WorkspaceService', kernel],
  ['extensionHost', 'ExtensionHostService', 'src/plugins/feature-extension-host/index.ts'],
] as const;
const sharedServices = new Map<string, string>(serviceOwners.map(([, name, file]) => [name, file]));
const sharedKeys = new Map<string, string>(serviceOwners.map(([key, , file]) => [key, file]));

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
  let childMounts = 0;
  let discovery = 0;
  const roots = new Set(['Context', 'FrontendKernel']);
  const serviceAliases = new Map<string, string>();
  const constructed = new Set<string>();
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
    // The kernel exports this helper for the existing ZIP host. It must not
    // become a second plugin entry point in feature modules or shared code.
    if (
      (ts.isIdentifier(node) ||
        ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
          (ts.isElementAccessExpression(node.parent) || ts.isBindingElement(node.parent) ||
            ts.isImportSpecifier(node.parent) || ts.isExportSpecifier(node.parent)))) &&
      node.text === 'mountCordisPlugin' &&
      file !== kernel
    ) {
      const parent = node.parent;
      if (file === extensionHost && ts.isCallExpression(parent) && parent.expression === node) {
        childMounts++;
      } else if (
        !(file === extensionHost && ts.isImportSpecifier(parent) && !parent.propertyName) &&
        !(file === 'src/core/kernel/index.ts' && ts.isExportSpecifier(parent))
      ) {
        fail(node, 'Only the existing extension host may mount Cordis children');
      }
    }
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) checkImport(node, literal(node.moduleSpecifier));
      const bindings = ts.isImportDeclaration(node) && node.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings))
        for (const item of bindings.elements) {
          const original = item.propertyName?.text ?? item.name.text;
          if (roots.has(original)) roots.add(item.name.text);
          if (sharedServices.has(original)) serviceAliases.set(item.name.text, original);
        }
    }
    if (ts.isNewExpression(node)) {
      const name = node.expression.getText(ast).split('.').at(-1)!;
      const service = serviceAliases.get(name) ?? name;
      const serviceOwner = sharedServices.get(service);
      if (serviceOwner) {
        if (file !== serviceOwner || constructed.has(service))
          fail(node, 'Inject the existing ' + service + ' instead of creating another instance');
        constructed.add(service);
      }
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
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const key = ts.isPropertyAccessExpression(node) ? node.name.text : literal(node.argumentExpression);
      if (key === 'dependencies' && node.expression.getText(ast).endsWith('manifest'))
        fail(node, 'Use inject instead of plugin-ID dependencies');
    }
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
          (receiver.endsWith('.registry') ||
            (ts.isElementAccessExpression(expr.expression) &&
              literal(expr.expression.argumentExpression) === 'registry')) &&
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
          file !== manager
        )
          fail(node, 'Use service injection instead of toggling other plugins');
        if (method === 'invoke' && arg) {
          const key = ts.isPropertyAccessExpression(arg) ? arg.name.text
            : ts.isElementAccessExpression(arg) ? literal(arg.argumentExpression) : undefined;
          const command = key ? IPC_COMMANDS[key as keyof typeof IPC_COMMANDS] : literal(arg);
          const writer = command && mutationOwners.get(command);
          if (writer && file !== writer)
            fail(node, 'Delegate plugin changes to ' + writer + ' instead of invoking ' + command);
        }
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
        if (['ctx', 'ctx.root', 'scope', 'this.ctx'].includes(receiver) &&
            (method === 'set' || method === 'provide')) {
          const key = literal(arg);
          const publisher = key && sharedKeys.get(key);
          if (publisher && publisher !== file)
            fail(node, 'Only ' + publisher + ' may publish or clear ' + key);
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
    if (file === extensionHost && childMounts !== 1)
      fail(ast, 'Reconcile all extension capabilities at one Cordis child mount site');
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
  "ctx['registry'].set('extension', other)",
  "ctx.set('tasks', localTasks)",
  "ctx.root.provide('assetMedia', media)",
  "scope.set('extensionHost', undefined)",
  'plugin.manifest.dependencies.map(start)',
  "plugin.manifest['dependencies']",
  "import { mountCordisPlugin as attach } from '@core/kernel'; attach(ctx, other)",
  "kernel['mountCordisPlugin'](ctx, other)",
  'const { mountCordisPlugin: attach } = kernel',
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

it('keeps plugin dependency ordering out of built-in manifests', () => {
  for (const { manifest } of BUILTIN_FRONTEND_PLUGINS) {
    expect(manifest, manifest.id + ' must use inject').not.toHaveProperty('dependencies');
  }
});

it.each([...mutationOwners])('keeps %s behind its existing writer', (command, writer) => {
  const name = Object.keys(IPC_COMMANDS).find(key =>
    IPC_COMMANDS[key as keyof typeof IPC_COMMANDS] === command,
  );
  const settings = 'src/plugins/ui-settings/components/UnifiedList.tsx';
  for (const arg of [JSON.stringify(command), 'IPC_COMMANDS.' + name, "ipc['" + name + "']"]) {
    const source = 'ctx.bridge.invoke(' + arg + ', request)';
    expect(scan(settings, source).errors).toEqual([expect.stringContaining(writer)]);
    expect(scan(writer, source).errors.filter(error => error.includes('Delegate plugin changes')))
      .toEqual([]);
  }
});

it('allows a derived plugin view and shared services but not local service copies', () => {
  const file = 'src/plugins/ui-settings/components/PluginList.tsx';
  const view = "ctx.bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_LIST, {}); ctx.tasks.getSnapshot()";
  expect(scan(file, view).errors).toEqual([]);
  expect(scan(file, "import { TaskService as Jobs } from '@core/services/task.service'; new Jobs(ctx)")
    .errors).toEqual([expect.stringContaining('Inject the existing TaskService')]);
  for (const service of sharedServices.keys()) {
    expect(scan(file, 'new services.' + service + '(ctx)').errors)
      .toEqual([expect.stringContaining('Inject the existing ' + service)]);
  }
});

it('allows one host child mount for all capabilities, independently of task queues', () => {
  const mount = "import { mountCordisPlugin } from '@core/kernel'; mountCordisPlugin(ctx, child)";
  expect(scan(extensionHost, mount).errors).toEqual([]);
  expect(scan(extensionHost, mount + '; mountCordisPlugin(ctx, other)').errors)
    .toEqual([expect.stringContaining('one Cordis child mount site')]);
  expect(scan('src/core/services/task.service.ts', mount).errors).not.toEqual([]);
  expect(scan('src/plugins/example/logic/jobs.ts',
    "const tasks = new Map(); tasks.set(id, job); ctx.effect(() => () => tasks.delete(id))",
  ).errors).toEqual([]);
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
