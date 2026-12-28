import type { ObjectGraph } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import type { FrontendKernel } from '../kernel/kernel';

export async function checkFileIdentity(kernel: FrontendKernel, graph: ObjectGraph) {
  if (!kernel.bridge.isTauri()) return graph;
  const missing = new Set(graph.missing);
  const entries = Object.entries(graph.paths).filter(([id]) => !missing.has(id));
  if (!entries.length) return graph;
  const values = await kernel.bridge.invoke(IPC_COMMANDS.HOST_FILE_IDENTITIES, {
    paths: entries.map(([, path]) => path),
  });
  if (values.length !== entries.length) throw new Error('文件身份核对不完整');
  const identities = { ...graph.identities };
  let changed = false;
  for (const [index, [id]] of entries.entries()) {
    const value = values[index];
    if (value === undefined || value === '') continue;
    if (value === null || (identities[id] && identities[id] !== value)) {
      missing.add(id);
      changed = true;
    } else if (!identities[id]) {
      identities[id] = value;
      changed = true;
    }
  }
  return changed ? { ...graph, identities, missing: [...missing] } : graph;
}
