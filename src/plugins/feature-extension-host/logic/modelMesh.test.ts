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
function richMeshBytes() {
  const start=24+48, end=start+216;
  const b=new Uint8Array(end+8+16), v=new DataView(b.buffer);
  b.set(new TextEncoder().encode('FLMESH02'));
  for (const [o,n] of [[8,2],[12,2],[16,1],[20,0],[24,0],[28,1],[32,0],[48,1],[52,1],[56,0xffffffff],[end,2],[end+4,2]]) v.setUint32(o,n,true);
  for (const o of [24,48]) { v.setFloat32(o+12,.2,true);v.setFloat32(o+16,.6,true);b.fill(255,o+20,o+24); }
  for(let i=0;i<6;i++) {
    const o=start+i*36;v.setFloat32(o,i%2?.5:-.5,true);v.setFloat32(o+4,i%3?.5:-.5,true);v.setFloat32(o+20,1,true);
    v.setFloat32(o+24,i%2,true);v.setFloat32(o+28,i%3===2?1:0,true);b.fill(255,o+32,o+36);
  }
  b.fill(127,end+8);
  return b;
}
it('decodes actual UV/material runs, untextured materials and embedded RGBA without extra geometric copies',()=>{
  const b=richMeshBytes(), m=decodeModelMesh(b);
  expect(m.format).toBe(2);
  if(m.format!==2) throw Error('not FLMESH02');
  expect(m.materials.map(x=>[x.first,x.count,x.texture])).toEqual([[0,1,0],[1,1,null]]);
  expect(m.textures).toEqual([{width:2,height:2,pixels:b.subarray(296)}]);
  expect(m.vertices.buffer).toBe(b.buffer);expect(m.textures[0].pixels.buffer).toBe(b.buffer);
});
it.each([[20,1],[12,0],[16,33],[28,2],[48,0],[32,2],[296-8,2049],[296-4,0]])('rejects invalid FLMESH02 integer at %s', (offset,value)=>{
  const b=richMeshBytes();new DataView(b.buffer).setUint32(offset,value,true);expect(()=>decodeModelMesh(b)).toThrow();
});
it('rejects bad UV, alpha, truncated texture and enormous fields',()=>{
  for(const [offset,value] of [[24+12,Infinity],[24+16,-1],[72+24,8193],[72+28,NaN]]) {
    const b=richMeshBytes();new DataView(b.buffer).setFloat32(offset,value,true);expect(()=>decodeModelMesh(b)).toThrow();
  }
  const b=richMeshBytes();b[72+35]=0;expect(()=>decodeModelMesh(b)).toThrow();
  const tr=richMeshBytes();expect(()=>decodeModelMesh(tr.subarray(0,tr.length-1))).toThrow();
});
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
