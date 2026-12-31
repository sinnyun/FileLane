import { expect, it, vi } from 'vitest';
import { decodeModelMesh, defaultModelCamera, modelAssetUrl, orbitModel, zoomModel, MAX_MODEL_BYTES, readModelMesh } from './modelMesh';

function meshBytes() {
  const bytes = new Uint8Array(96);
  bytes.set(new TextEncoder().encode('FLMESH01'));
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 1, true);
  [12, 40, 68].forEach((offset, i) => {
    view.setFloat32(offset, i === 2 ? .5 : -.5, true);
    view.setFloat32(offset + 4, i === 1 ? 1 : -.5, true);
    view.setFloat32(offset + 20, 1, true); bytes[offset + 27] = 255;
  });
  return bytes;
}
it('accepts exact bounded native mesh binary without copying its geometry', () => {
  const bytes = meshBytes();
  const mesh = decodeModelMesh(bytes);
  expect(mesh.triangleCount).toBe(1);
  expect(mesh.vertices.byteLength).toBe(84);
  expect(mesh.vertices.buffer).toBe(bytes.buffer);
});
it.each([
  ['wrong magic', (b:Uint8Array) => { b[0] = 0; }],
  ['empty', (b:Uint8Array) => { b[8] = 0; }],
  ['excess count', (b:Uint8Array) => { new DataView(b.buffer).setUint32(8, 250001, true); }],
  ['nonfinite', (b:Uint8Array) => { new DataView(b.buffer).setFloat32(12, Infinity, true); }],
  ['non-normalized', (b:Uint8Array) => { new DataView(b.buffer).setFloat32(12, 1.1, true); }],
  ['invalid normal', (b:Uint8Array) => { new DataView(b.buffer).setFloat32(32, 0, true); }],
  ['transparency', (b:Uint8Array) => { b[39] = 0; }],
])('rejects %s', (_name, edit) => {
  const bytes = meshBytes(); edit(bytes);
  expect(() => decodeModelMesh(bytes)).toThrow();
});
it('rejects extra or truncated bytes and oversized data', () => {
  expect(() => decodeModelMesh(meshBytes().subarray(0,95))).toThrow();
  expect(() => decodeModelMesh(new Uint8Array(97))).toThrow();
  expect(() => decodeModelMesh(new Uint8Array(MAX_MODEL_BYTES+1))).toThrow();
});
it('allows only opaque fixed local model origin tokens', () => {
  expect(modelAssetUrl('a'.repeat(64)+'.flmesh','http:')).toBe('http://model.localhost/'+ 'a'.repeat(64)+'.flmesh');
  expect(modelAssetUrl('a'.repeat(64)+'.flmesh','https:')).toContain('https://model.localhost/');
  for (const token of ['https://foo/x.flmesh','D:/foo.flmesh','a'.repeat(64)+'.flmesh?x=1','../x.flmesh','ABC.flmesh','../'+'a'.repeat(64)+'.flmesh']) {
    expect(modelAssetUrl(token,'http:')).toBeNull();
  }
});
it('streams a bounded response and refuses an oversized declared length', async () => {
  const request = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(meshBytes())).mockResolvedValueOnce(
    new Response(meshBytes(), { headers: { 'Content-Length': String(MAX_MODEL_BYTES + 1) } }));
  const signal = new AbortController().signal;
  expect((await readModelMesh('http://model.localhost/example',signal)).triangleCount).toBe(1);
  expect(request).toHaveBeenCalledWith('http://model.localhost/example',{ signal, credentials:'omit', redirect:'error' });
  await expect(readModelMesh('http://model.localhost/example',signal)).rejects.toThrow('超出限制');
});
it('limits keyboard/pointer camera transforms and reset defaults', () => {
  const camera = defaultModelCamera();
  orbitModel(camera,10000,10000); expect(camera.pitch).toBe(1.54); expect(Math.abs(camera.yaw)).toBeLessThan(2*Math.PI);
  orbitModel(camera,0,-10000); expect(camera.pitch).toBe(-1.54);
  zoomModel(camera,99999); expect(camera.zoom).toBe(5);
  zoomModel(camera,.0001); expect(camera.zoom).toBe(.3);
  expect(defaultModelCamera()).toMatchObject({ zoom: 1 });
});
