import { IPC_COMMANDS, IPC_EVENTS } from '@shared/protocol';
import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const root = 'src-tauri/src/plugins';
const modules = new Set(
  fs.readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name),
);

// Source guard for direct references, not a Rust type resolver. Mask literals
// before matching so scripts, log messages and documentation are not imports.
function rustCode(source: string) {
  return source.replace(
    /\/\/[^\n]*|\/\*[\s\S]*?\*\/|(?:br|r)(#+)"[\s\S]*?"\1|b?"(?:\\[\s\S]|[^"\\])*"|'(?:\\.|[^'\\\n])'/g,
    value => value.replace(/[^\n]/g, ' '),
  );
}

function violations(file: string, source: string) {
  const parts = file.split('/');
  const owner = parts[0];
  const depth = parts.length - (file.endsWith('/mod.rs') ? 1 : 0);
  const code = rustCode(source);
  const errors: string[] = [];
  function report(match: RegExpMatchArray, reason: string) {
    const line = code.slice(0, match.index).split('\n').length;
    errors.push(root + '/' + file + ':' + line + ' ' + reason);
  }
  for (const match of code.matchAll(
    /\b(?:BackendKernel|Context)\s*::\s*(?:new|default)\s*\(|\.\s*(?:register_plugin_factory|enable_plugin|disable_plugin)\s*\(/g,
  )) {
    report(match, 'The kernel owns root creation and plugin activation. Use Cordis services.');
  }
  for (const match of code.matchAll(/\buse\s+crate\s*::\s*plugins\s*(?:as\s+\w+\s*)?;/g)) {
    report(match, 'Do not alias the plugin namespace. Inject a Cordis service.');
  }
  // Include use crate::{plugins::other, ...} and relative sibling imports.
  // In a nested module super::foo can still be inside the same plugin.
  for (const match of code.matchAll(/\b(plugins\s*::|(?:super\s*::\s*)+)\s*(\w+|\*|\{[^}]*\})/g)) {
    const [, prefix, target] = match;
    const absolute = prefix.startsWith('plugins');
    if (!absolute && prefix.split('::').length - 1 < depth) continue;
    const names = target.startsWith('{')
      ? target.slice(1, -1).split(',').map(item => item.trim().split(/\W/)[0])
      : [target];
    if (names.some(name => name && name !== owner && (absolute || modules.has(name))))
      report(match, 'Use an injected service instead of importing ' + match[0]);
  }
  return errors;
}

it('keeps native plugins inside their module and the existing Cordis kernel', () => {
  const errors: string[] = [];
  for (const raw of fs.readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    const file = raw.replaceAll('\\', '/');
    if (!file.endsWith('.rs') || !file.includes('/')) continue;
    errors.push(...violations(file, fs.readFileSync(path.join(root, file), 'utf8')));
  }
  expect(modules.has('extension_host')).toBe(true);
  expect(errors).toEqual([]);
});

it.each([
  'use crate::plugins::tracedraw_bridge::batch;',
  'use crate::{core::BoxFuture, plugins :: review_pdf :: Export};',
  'use crate::plugins::{order_pack, review_pdf};',
  'use super::order_pack::inspect;',
  'use super::{order_pack, review_pdf};',
  'use crate::plugins as other;',
  'let ctx = cordis::Context::new();',
  'let kernel = BackendKernel::new(cache, config);',
  'kernel.register_plugin_factory(id, factory);',
  'kernel.enable_plugin(id).await;',
  'kernel.disable_plugin(id).await;',
])('rejects native plugin bypass: %s', source => {
  expect(violations('extension_host/mod.rs', source)).toHaveLength(1);
});

it('permits native scoped children, own modules and optional services', () => {
  const example = [
    'use crate::plugins::extension_host::package;',
    'let svc = ctx.try_service::<TraceDrawService>().ok();',
    'ctx.spawn(PreparedPlugin::from_input(child, ())).await?;',
    'ctx.effect(move || async move { rt.stop(); })?;',
    '// Context::new()',
    'let text = r#"use crate::plugins::order_pack::inspect;"#;',
  ];
  expect(violations('extension_host/mod.rs', example.join('\n'))).toEqual([]);
  expect(violations('extension_host/actions.rs', 'use super::order_pack::inspect;')).toEqual([]);
  expect(violations('extension_host/actions.rs', 'use super::super::order_pack::inspect;')).toHaveLength(1);
});

// Compare the existing catalogs; do not pin a third list. If the flat Rust
// modules start exporting computed constants, fail rather than skipping them.
function protocolTable(source: string, name: 'commands' | 'events') {
  const body = source.match(new RegExp('\\bpub\\s+mod\\s+' + name + '\\s*\\{([^}]*)\\}'))?.[1];
  if (!body) throw new Error('Missing Rust protocol module: ' + name);
  const contents = body.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '');
  const declarations = Array.from(contents.matchAll(/\bpub\s+const\s+(\w+)\s*:\s*&str\s*=\s*"([^"\\]+)"\s*;/g));
  expect(declarations.length).toBeGreaterThan(0);
  expect(declarations.length).toBe((contents.match(/\bpub\s+const\b/g) ?? []).length);
  const entries = declarations.map(([, key, value]) => [key, value] as const);
  expect(new Set(entries.map(([k]) => k)).size).toBe(entries.length);
  expect(new Set(entries.map(([, v]) => v)).size).toBe(entries.length);
  return Object.fromEntries(entries);
}

it('matches every public native command and event name to the frontend protocol', () => {
  const native = fs.readFileSync('src-tauri/src/shared/protocol.rs', 'utf8');
  expect(protocolTable(native, 'commands')).toEqual(IPC_COMMANDS);
  // IPC_PUSH is the transport envelope, not an event carried inside itself.
  expect(protocolTable(native, 'events')).toEqual({ ...IPC_EVENTS, IPC_PUSH: 'ipc:push' });
});

it('keeps feature declarations, native modules and factory registrations in sync', () => {
  const cargo = fs.readFileSync('src-tauri/Cargo.toml', 'utf8');
  const features = cargo.split(/^\[features\][ \t]*\r?$/m)[1]?.split(/^\[/m)[0] ?? '';
  const declared = Array.from(features.matchAll(/^\s*(plugin-[\w-]+)\s*=/gm), m => m[1]);
  const modFile = fs.readFileSync('src-tauri/src/plugins/mod.rs', 'utf8').replace(/\/\/[^\n]*/g, '');
  const enabledModules = Array.from(modFile.matchAll(/#\[\s*cfg\s*\(\s*feature\s*=\s*"(plugin-[\w-]+)"\s*\)\s*\]\s*pub\s+mod\s+(\w+)\s*;/g), m => [m[1], m[2]].join(':'));
  const lib = fs.readFileSync('src-tauri/src/lib.rs', 'utf8').replace(/\/\/[^\n]*/g, '');
  const registrations = Array.from(lib.matchAll(/#\[\s*cfg\s*\(\s*feature\s*=\s*"(plugin-[\w-]+)"\s*\)\s*\]\s*kernel\s*\.\s*register_plugin_factory\s*\(\s*"([^"]+)"\s*,(?:(?!register_plugin_factory)[\s\S])*?\bcrate\s*::\s*plugins\s*::\s*(\w+)\s*::\s*spawn\b/g));
  expect(declared.length).toBeGreaterThan(0);
  expect(registrations.length).toBe((lib.match(/\.\s*register_plugin_factory\s*\(/g) ?? []).length);
  expect(new Set(registrations.map(m => m[2])).size).toBe(registrations.length);
  expect(registrations.map(m => m[1]).sort()).toEqual(declared.sort());
  const actualBindings = registrations.map(([, feature, , module]) => feature + ':' + module);
  expect(actualBindings.sort()).toEqual(enabledModules.sort());
  // A registered plugin does not have to be a default-enabled Cargo feature.
});
