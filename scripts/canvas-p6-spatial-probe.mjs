// Opt-in architecture verification, never imported by FileLane. No project IO.
// Run: bun scripts/canvas-p6-spatial-probe.mjs
import assert from 'node:assert/strict';
import RBush from 'rbush';

// Input is *resolved* XYFlow world geometry/stacking, not a copy of FileLane's
// user model. Ordinal resolves identical z in native render order.
export class SceneGeometry {
  tree = new RBush();
  byId = new Map();
  constructor(nodes) {
    const entries = nodes.map((node, i) => this.entry(node, i));
    for (const e of entries) this.byId.set(e.id, e);
    this.tree.load(entries);
  }
  entry(node, ordinal) {
    return {id: node.id, z: node.z, native: node.native, ordinal, minX: node.x,
      minY: node.y, maxX: node.x + node.w, maxY: node.y + node.h};
  }
  change(node) {
    const old = this.byId.get(node.id);
    if (!old) throw Error('unknown node');
    const entry = this.entry(node, old.ordinal);
    this.tree.remove(old);
    this.tree.insert(entry);
    this.byId.set(node.id, entry);
  }
  region(box) {
    return this.tree.search(box).sort((a,b) => a.z - b.z || a.ordinal - b.ordinal);
  }
  hit(x,y) {
    return this.region({minX:x,minY:y,maxX:x,maxY:y}).at(-1)?.id ?? null;
  }
  // The first safe prototype can have ONE static plane. Where this would put
  // an upper virtual note below a native card, promote that note, and any
  // overlapping card over it, instead of silently changing visual/hit order.
  layerPlan(box, activeIds) {
    const ordered = this.region(box), native = new RBush(), nativeIds = [], staticIds = [];
    for (const entry of ordered) {
      if (entry.native || activeIds.has(entry.id) || native.collides(entry)) {
        nativeIds.push(entry.id); native.insert(entry);
      } else staticIds.push(entry.id);
    }
    return {nativeIds, staticIds};
  }
}

const count = 10000;
const nodes = Array.from({length: count},(_,i) => ({
  id:'sheet-'+i,x:(i%100)*230-1000,y:Math.floor(i/100)*150-1000,w:200,h:120,z:1,native:false
}));
const index = new SceneGeometry(nodes);
const viewport = {minX:-800,minY:-800,maxX:7200,maxY:4000};
const before = index.region(viewport);
assert(before.length > 500 && before.length < count);
const picked = before[123];
assert.equal(index.hit(picked.minX+1,picked.minY+1),picked.id);
const plan = index.layerPlan(viewport,new Set([picked.id]));
assert.equal(plan.nativeIds.length,1);
assert.equal(plan.staticIds.length+plan.nativeIds.length,before.length);
assert.equal(index.byId.size,count); // no graph/minimap node removed
const slot = nodes.find(x=>x.id===picked.id);
index.change({...slot,x:-9000,y:-8000});
assert.notEqual(index.hit(picked.minX+1,picked.minY+1),picked.id);
assert.equal(index.hit(-8999,-7999),picked.id);
index.change(slot);
assert.equal(index.hit(picked.minX+1,picked.minY+1),picked.id);
const overlap = new SceneGeometry([
  {id:'low',x:0,y:0,w:20,h:20,z:0,native:false},
  {id:'file',x:10,y:0,w:20,h:20,z:1,native:true},
  {id:'a',x:20,y:1,w:18,h:20,z:2,native:false},
  {id:'b',x:35,y:2,w:20,h:20,z:2,native:false},
]);
assert.equal(overlap.hit(36,3),'b');
assert.deepEqual(overlap.layerPlan({minX:-1,minY:-1,maxX:60,maxY:30},new Set()),
  {nativeIds:['file','a','b'],staticIds:['low']});
console.log(JSON.stringify({ok:true,graphIds:index.byId.size,visible:before.length,
  activeNative:plan.nativeIds.length,static:plan.staticIds.length,
  verified:['point hit','marquee candidates','geometry update+restore','native/virtual overlap and same-z order'],
  notVerified:['native renderer','pointer/keyboard/pen','selection/undo/persistence','FPS']},null,2));
