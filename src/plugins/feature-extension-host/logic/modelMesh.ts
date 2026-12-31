/** FLMESH01/02: host validated bounded normalized triangle soup, not executable content. */
export const MAX_MODEL_TRIANGLES = 250_000;
export const MODEL_STRIDE = 28, MODEL_HEADER = 12;
export const RICH_MODEL_STRIDE = 36, RICH_MODEL_HEADER = 24, MATERIAL_STRIDE = 24;
export const MAX_TEXTURE_BYTES = 32 * 1024 * 1024;
export const MAX_MODEL_BYTES = 64 * 1024 * 1024;
export type ModelTexture = { width: number; height: number; pixels: Uint8Array };
export type ModelMaterial = { first: number; count: number; texture: number | null; metallic: number; roughness: number; color: readonly [number,number,number] };
type Geometry = { vertices: Uint8Array; triangleCount: number; radius: number };
export type LegacyModel = Geometry & { format: 1 };
export type TexturedModel = Geometry & { format: 2; materials: ModelMaterial[]; textures: ModelTexture[] };
export type ModelMesh = LegacyModel | TexturedModel;

export function modelAssetUrl(token: string, protocol = location.protocol): string | null {
  if (!/^[a-f0-9]{64}\.flmesh$/.test(token)) return null;
  return (protocol === 'https:' ? 'https' : 'http') + '://model.localhost/' + token;
}

export function decodeModelMesh(bytes: Uint8Array): ModelMesh {
  const invalid = (): never => { throw Error('模型几何缓存格式无效'); };
  if (bytes.byteLength < MODEL_HEADER || bytes.byteLength > MAX_MODEL_BYTES) return invalid();
  const magic = new TextDecoder().decode(bytes.subarray(0, 8));
  if (magic !== 'FLMESH01' && magic !== 'FLMESH02') return invalid();
  const rich = magic === 'FLMESH02';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const triangleCount = view.getUint32(8, true);
  if (triangleCount < 1 || triangleCount > MAX_MODEL_TRIANGLES) return invalid();
  const materials: ModelMaterial[] = [], textures: ModelTexture[] = [];
  let vertexStart = MODEL_HEADER, textureCount = 0;
  const stride = rich ? RICH_MODEL_STRIDE : MODEL_STRIDE;
  if (rich) {
    if (bytes.length < RICH_MODEL_HEADER) return invalid();
    const materialCount = view.getUint32(12,true);
    textureCount = view.getUint32(16,true);
    if (materialCount < 1 || materialCount > 128 || textureCount > 32 || view.getUint32(20,true) !== 0) return invalid();
    vertexStart = RICH_MODEL_HEADER + materialCount * MATERIAL_STRIDE;
    if (bytes.length < vertexStart) return invalid();
    let covered = 0;
    for (let i=RICH_MODEL_HEADER; i<vertexStart; i+=MATERIAL_STRIDE) {
      const first = view.getUint32(i,true), count = view.getUint32(i+4,true), texture = view.getUint32(i+8,true);
      const metallic = view.getFloat32(i+12,true), roughness = view.getFloat32(i+16,true);
      if (first !== covered || count < 1 || covered + count > triangleCount ||
        (texture !== 0xffffffff && texture >= textureCount) || !Number.isFinite(metallic) || metallic<0 || metallic>1 ||
        !Number.isFinite(roughness) || roughness<0 || roughness>1 || bytes[i+23] !== 255) return invalid();
      materials.push({ first,count,texture:texture===0xffffffff?null:texture,metallic,roughness,color:[bytes[i+20],bytes[i+21],bytes[i+22]] });
      covered += count;
    }
    if (covered !== triangleCount) return invalid();
  }
  const vertexEnd = vertexStart + triangleCount * 3 * stride;
  if (bytes.length < vertexEnd || (!rich && bytes.length !== vertexEnd)) return invalid();
  let radius2 = 0;
  for (let i = vertexStart; i < vertexEnd; i += stride) {
    let distanceSq = 0;
    for (let j = 0; j < 12; j += 4) {
      const val = view.getFloat32(i + j, true);
      if (!Number.isFinite(val) || Math.abs(val) > 1) return invalid();
      distanceSq += val * val;
    }
    radius2 = Math.max(radius2, distanceSq);
    const nx = view.getFloat32(i + 12, true), ny = view.getFloat32(i + 16, true), nz = view.getFloat32(i + 20, true);
    const length = nx * nx + ny * ny + nz * nz;
    if (!Number.isFinite(length) || Math.abs(nx)>1 || Math.abs(ny)>1 || Math.abs(nz)>1 || length < .9*.9 || length > 1.1*1.1 || bytes[i + stride - 1] !== 255) return invalid();
    if (rich) {
      const u=view.getFloat32(i+24,true), v=view.getFloat32(i+28,true);
      if (!Number.isFinite(u) || !Number.isFinite(v) || Math.abs(u)>8192 || Math.abs(v)>8192) return invalid();
    }
  }
  const geo = { triangleCount, vertices: bytes.subarray(vertexStart,vertexEnd), radius: Math.sqrt(radius2) };
  if (!rich) return { ...geo, format: 1 };
  let texOffset = vertexEnd, totalTexture = 0;
  for (let i=0;i<textureCount;i++) {
    if (texOffset + 8 > bytes.length) return invalid();
    const width=view.getUint32(texOffset,true),height=view.getUint32(texOffset+4,true);
    if (!width || !height || width>2048 || height>2048) return invalid();
    const byteCount=width*height*4;
    totalTexture += byteCount;
    if (totalTexture>MAX_TEXTURE_BYTES || texOffset+8+byteCount>bytes.length) return invalid();
    textures.push({ width,height,pixels:bytes.subarray(texOffset+8,texOffset+8+byteCount) });
    texOffset += 8+byteCount;
  }
  if (texOffset !== bytes.length) return invalid();
  return { ...geo, format: 2, materials, textures };
}

export async function readModelMesh(url: string, signal: AbortSignal): Promise<ModelMesh> {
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
