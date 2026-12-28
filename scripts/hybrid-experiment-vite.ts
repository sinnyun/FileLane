import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

/**
 * FileLane's pinned XYFlow mount seam. Default-on for dev and production,
 * runtime preference can restore native wrappers and FILELANE_HYBRID=0
 * bypasses this entire integration. No edits to installed package files.
 * If the pinned renderer contract changes, use the unmodified native renderer.
 */
export function hybridExperiment(root: string): Plugin | undefined {
  if (process.env.FILELANE_HYBRID === '0') return;
  const packageRoot = path.join(root, 'node_modules', '@xyflow', 'react');
  const systemRoot = path.join(root, 'node_modules', '@xyflow', 'system');
  const sourcePath = path.join(packageRoot, 'dist', 'index.js');
  const from = 's=Hr(t.onlyRenderVisibleElements),c=Ur(),l;';
  const tail =
    'let u;return n[39]===l?u=n[40]:(u=/* @__PURE__ */ Z(`div`,{className:`react-flow__nodes`,style:Kn,children:l}),n[39]=l,n[40]=u),u}';
  const matches = (code: string) => code.split(from).length === 2 && code.split(tail).length === 2;
  try {
    if (
      JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version !==
        '13.1.0' ||
      JSON.parse(readFileSync(path.join(systemRoot, 'package.json'), 'utf8')).version !== '1.0.2' ||
      !matches(readFileSync(sourcePath, 'utf8'))
    )
      throw Error('pinned XYFlow renderer contract changed');
  } catch (err) {
    console.warn('[FileLane] 混合渲染不可用，继续原生画布：', err);
    return;
  }
  const hook = path
    .join(root, 'src/plugins/workspace-reactflow/components/useHybridOverview.tsx')
    .replaceAll('\\', '/');
  // Default is the validated mixed-aware mode. Developers may explicitly choose
  // pure-note-only mode for historical comparison.
  const mixed = process.env.FILELANE_HYBRID_MIXED !== '0';
  const into =
    'H=FileLaneHybrid(Hr(t.onlyRenderVisibleElements),$(),t,' +
    JSON.stringify(mixed) +
    '),s=H.nativeIds,c=Ur(),l;';
  const replacement =
    'return Z(`div`,{className:`react-flow__nodes`,style:Kn,children:H.compose(l)})}';
  return {
    name: 'filelane-hybrid-renderer',
    enforce: 'pre',
    // Prevent Vite dev optimizer from bundling past the transform seam.
    config() {
      return {
        optimizeDeps: {
          exclude: ['@xyflow/react'],
          include: ['@xyflow/react > react-compiler-runtime'],
        },
      };
    },
    transform(code, id) {
      if (
        !id
          .split('?')[0]!
          .replaceAll('\\', '/')
          .endsWith('/node_modules/@xyflow/react/dist/index.js')
      )
        return;
      if (!matches(code)) {
        this.warn('FileLane hybrid seam mismatch; retaining native XYFlow renderer');
        return;
      }
      return {
        code:
          code.replace(from, into).replace(tail, replacement) +
          '\nimport {useHybridOverview as FileLaneHybrid} from ' +
          JSON.stringify(hook) +
          ';\n',
        map: null,
      };
    },
  };
}
