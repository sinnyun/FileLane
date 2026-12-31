/** FLMESH01: host validated normalized triangle soup, not a script or a model file. */
export const MAX_MODEL_TRIANGLES = 250_000;
export const MODEL_STRIDE = 28, MODEL_HEADER = 12;
export const MAX_MODEL_BYTES = MODEL_HEADER + MAX_MODEL_TRIANGLES * 3 * MODEL_STRIDE;
export type ModelMesh = { vertices: Uint8Array; triangleCount: number; radius: number };

export function modelAssetUrl(token: string, protocol = location.protocol): string | null {
  if (!/^[a-f0-9]{64}\.flmesh$/.test(token)) return null;
  return (protocol === 'https:' ? 'https' : 'http') + '://model.localhost/' + token;
}

export function decodeModelMesh(bytes: Uint8Array): ModelMesh {
  const invalid = () => { throw Error('模型几何缓存格式无效'); };
  if (bytes.byteLength < MODEL_HEADER || bytes.byteLength > MAX_MODEL_BYTES ||
    new TextDecoder().decode(bytes.subarray(0, 8)) !== 'FLMESH01') return invalid();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const triangleCount = view.getUint32(8, true);
  if (triangleCount < 1 || triangleCount > MAX_MODEL_TRIANGLES ||
    bytes.byteLength !== MODEL_HEADER + triangleCount * 3 * MODEL_STRIDE) return invalid();
  let radius2 = 0;
  for (let i = MODEL_HEADER; i < bytes.length; i += MODEL_STRIDE) {
    let distanceSq = 0;
    for (let j = 0; j < 12; j += 4) {
      const val = view.getFloat32(i + j, true);
      if (!Number.isFinite(val) || Math.abs(val) > 1) return invalid();
      distanceSq += val * val;
    }
    radius2 = Math.max(radius2, distanceSq);
    const nx = view.getFloat32(i + 12, true), ny = view.getFloat32(i + 16, true), nz = view.getFloat32(i + 20, true);
    const length = nx * nx + ny * ny + nz * nz;
    if (!Number.isFinite(length) || length < .9*.9 || length > 1.1*1.1 || view.getUint8(i + 27) !== 255) return invalid();
  }
  return { triangleCount, vertices: bytes.subarray(MODEL_HEADER), radius: Math.sqrt(radius2) };
}

export async function readModelMesh(url: string, signal: AbortSignal): Promise<ModelMesh> {
  // The dedicated local scheme accepts only this validated token. Never pass plugin URLs.
  const response = await fetch(url, { signal, credentials: 'omit', redirect: 'error' });
  if (!response.ok || !response.body) throw Error('无法读取模型几何缓存');
  const length = Number(response.headers.get('content-length'));
  if (length > MAX_MODEL_BYTES) throw Error('模型几何缓存超出限制');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_MODEL_BYTES) throw Error('模型几何缓存超出限制');
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return decodeModelMesh(bytes);
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export interface ModelCamera { yaw: number; pitch: number; zoom: number }
export const defaultModelCamera = (): ModelCamera => ({ yaw: -.55, pitch: .36, zoom: 1 });
export function orbitModel(camera: ModelCamera, dx: number, dy: number) {
  camera.yaw = (camera.yaw + dx * .012) % (Math.PI * 2);
  camera.pitch = Math.max(-1.54, Math.min(1.54, camera.pitch + dy * .012));
}
export function zoomModel(camera: ModelCamera, factor: number) {
  camera.zoom = Math.max(.3, Math.min(5, camera.zoom * factor));
}
