import { describe, expect, it, vi } from 'vitest';
import type { Context } from 'cordis';
import { applyEagleTarget, eaglePathMode, orderedFolders, type EagleTarget } from './eagleVault';

describe('Eagle asset routes', () => {
  it('recognizes pack and library drops, not their internal files or similar names', () => {
    expect(eaglePathMode('D:/活动.EAGLEPACK')).toBe('pack');
    expect(eaglePathMode('E:\\存档.LIBRARY\\')).toBe('index');
    expect(eaglePathMode('D:/a.library/images/x.info/a.png')).toBe(null);
    expect(eaglePathMode('D:/x.eaglepack.bak')).toBe(null);
  });
  it('retains ancestor order and distinguishes folders sharing a name; cycles never hide entries', () => {
    const f = (id:string, parentId:string|null, name:string) => ({id,parentId,name,order:0});
    const list = orderedFolders([f('c','a','素材'), f('d','b','素材'), f('a',null,'会议'), f('b',null,'晚会'),f('x','y','已存在的旧记录'),f('y','x','其子项')]);
    expect(list.slice(0,4).map(r=>r.breadcrumb)).toEqual(['会议','会议 / 素材','晚会','晚会 / 素材']);
    expect(new Set(list.map(r=>r.folder.id)).size).toBe(6);
    expect(list).toHaveLength(6);
  });
  const target: EagleTarget = { mode:'pack',path:'D:/example.eaglepack',vaultId:'captured',folderId:'chosen',destination:'保留路径' };
  it('pack import uses the captured target and library index never calls managed import', async () => {
    const invoke=vi.fn().mockResolvedValue({sourceId:'a',imported:1,existing:0,missing:0,folders:1});
    const ctx={bridge:{invoke}} as unknown as Context;
    await applyEagleTarget(ctx,target);
    await applyEagleTarget(ctx,{...target,mode:'index',path:'F:/assets.library',folderId:null});
    expect(invoke.mock.calls).toEqual([
      ['asset-vault:import-eagle-pack',{vaultId:'captured',path:'D:/example.eaglepack',folderId:'chosen'}],
      ['asset-vault:index-eagle-library',{vaultId:'captured',path:'F:/assets.library',folderId:null}],
    ]);
  });
  it('refuses migration without a stable Eagle source; correct migration passes source ID, not folder or label', async () => {
    const invoke=vi.fn();
    const ctx={bridge:{invoke}} as unknown as Context;
    const move={...target,mode:'relink' as const,path:'G:/new.library'};
    await expect(applyEagleTarget(ctx,move)).rejects.toThrow('原先索引');
    expect(invoke).not.toHaveBeenCalled();
    await applyEagleTarget(ctx,{...move,source:{id:'old',name:'资料',kind:'eagle_library',mode:'indexed',rootPath:'F:/old.library'}});
    expect(invoke).toHaveBeenCalledWith('asset-vault:relink-eagle-library',{vaultId:'captured',sourceId:'old',path:'G:/new.library'});
  });
});
