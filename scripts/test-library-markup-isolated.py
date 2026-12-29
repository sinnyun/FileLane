"""Library markup interaction check: actual FileLane frontend, private Chromium, synthetic archive data.
Run: python -B scripts/test-library-markup-isolated.py
No native application/API, actual permissions, real archive operation or user's project is accessed.
"""
import asyncio
import importlib.util
import json
from pathlib import Path
import re
import sys
sys.dont_write_bytecode=True
from playwright.async_api import expect

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("isolated_browser_markup_host",HERE/"test-browser-markup-isolated.py")
ui=importlib.util.module_from_spec(spec)
spec.loader.exec_module(ui)
ROOT=r"F:\演示资料\设计归档"


def synthetic():
    projects=[]
    for flavor, name in enumerate(("20260102 春日试样","20260203 排版草稿","20260304 部分保护","20260405 待核项目")):
        path=ROOT+"\\"+name
        files=[dict(relPath=r,size=32640+i,mtimeMs=1700000000000,offline=True) for i,r in enumerate(
            ["封面/聚焦图片.png","样稿/彩页示意.jpg","说明/验收说明.txt"])]
        lock=dict(supported=True,locked=flavor==0,lockedCount=(2,0,1,0)[flavor],totalCount=2,
                  partial=flavor==2,unknown=flavor==3,reason="")
        item=dict(path=path,name=name,files=files,cover=files[0]["relPath"] if flavor!=1 else "",
                  originalCover=files[0]["relPath"] if flavor!=1 else "",
                  coverFile="聚焦图片.png" if flavor==0 else "",fileTags={},searches=[],projectType="设计测试",
                  summary="合成资料，仅供界面验收",tags=["示例"],checked="",scanned=1700000000000,
                  hasFolioMeta=True)
        if flavor!=1:
            item.update(archive=name+".zpaq",archiveInfo=dict(mode="archived",archiveFileName=name+".zpaq",
                 versions=3,volumeCount=2,archiveBytes=22331,lockStatus=lock))
        projects.append(item)
    return dict(name="合成资料库",path=ROOT,projects=projects)


async def seed(page,lib):
    await page.evaluate("""async lib=>{
      if (window.__TAURI_INTERNALS__) throw Error('Refusing non-isolated native context');
      const db=await new Promise((yes,no)=>{const r=indexedDB.open('keyval-store',1);r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('keyval'))r.result.createObjectStore('keyval')};r.onsuccess=()=>yes(r.result);r.onerror=()=>no(r.error)});
      await new Promise((yes,no)=>{const tx=db.transaction('keyval','readwrite');tx.objectStore('keyval').put({libs:[lib]},'filelane.library.v1');tx.oncomplete=yes;tx.onerror=()=>no(tx.error)});db.close();
      localStorage.setItem('filelane.library.location',JSON.stringify({library:lib.path,selected:lib.projects[0].path,detail:true}));
      const url=performance.getEntriesByType('resource').map(x=>x.name).find(x=>new URL(x).pathname.endsWith('/src/core/services/bridge.service.ts'));
      if(!url)throw Error('private test bridge not found');
      const {BridgeService}=await import(url);
      const proto=BridgeService.prototype; const invoke=proto.invoke, asset=proto.toAssetUrl;
      proto.isTauri=function(){return true}; // desktop controls only; there is no Tauri native backend
      window.__libraryUiTestHost=[];
      proto.invoke=function(cmd,r={}){
        window.__libraryUiTestHost.push([cmd,r?.action||'']);
        if(cmd==='fs:query-index'){
          const entry={id:'demo-global',path:lib.path+String.fromCharCode(92)+'全局演示.txt',name:'全局演示.txt',size:18,kind:'file',mtimeMs:1700000000000,mimeType:'text/plain'};
          const entries=entry.name.includes(r.query||'')?[entry]:[];
          return Promise.resolve({entries,totalIndexed:1,matched:entries.length,elapsedMs:1})
        }
        if(cmd==='library:archive') return Promise.resolve({mounts:[],mountInfos:[],message:'合成只读状态'});
        const mock=Object.create(this);mock.isTauri=()=>false;
        return invoke.call(mock,cmd,r);
      };
      proto.toAssetUrl=function(p,...rest){const mock=Object.create(this);mock.isTauri=()=>false;return asset.call(mock,p,...rest)};
    }""", lib)


async def exercise(page,out,unused_record):
    data=synthetic()
    await seed(page,data)
    await page.get_by_label("工作空间").get_by_role("button",name="项目库",exact=True).click()
    lib=page.locator(".fl-library")
    header=page.locator(".fl-titlebar")
    addr=lib.get_by_test_id("fb-address-bar")
    evidence=[]; layout_issues=[]
    def ok(check,**facts):
        evidence.append(dict(check=check,**facts)); print("LIBRARY",json.dumps(evidence[-1],ensure_ascii=True),flush=True)
        (out/"library-checks.json").write_text(json.dumps(evidence,ensure_ascii=False,indent=2),encoding="utf8")

    query=header.locator("input[type=search]")
    await expect(query).to_be_visible(timeout=18000)
    await expect(query).to_be_editable()
    sort=addr.locator('summary[aria-label^="排序，"]')
    group=addr.locator('summary[aria-label^="分组，"]')
    view=addr.locator('summary[aria-label^="视图模式"]')
    colfilter=addr.locator('summary[aria-label^="筛选与集合"]')
    for control in (sort,group,view,colfilter):
        await expect(control).to_be_visible()
        assert await control.locator("svg").count()
        assert await control.get_attribute("title")
        await control.click()
        assert await control.evaluate("e=>e.closest('details').open")
        await page.keyboard.press("Escape")
    copy=addr.get_by_role("button",name="复制路径",exact=True)
    if await copy.count():
        cr=await ui.geometry(copy)
        for control in (sort,group,view,colfilter):
            rr=await ui.geometry(control)
            assert rr["x"]>=cr["right"]-1 and abs(rr["y"]+rr["h"]/2-cr["y"]-cr["h"]/2)<12,(cr,rr)
    assert not await lib.locator(".fl-fb-root input[type=search]").count(),"duplicate detail search"
    task=lib.get_by_role("button",name="任务记录",exact=True)
    mgmt=lib.locator('summary').filter(has_text="库管理")
    await expect(task).to_be_visible()
    await expect(mgmt).to_be_visible()
    a,b=await ui.geometry(mgmt),await ui.geometry(task)
    if max(a["right"],b["right"]) >= (await page.evaluate("innerWidth"))*.58:
        layout_issues.append(("library commands not left",a,b))
    await mgmt.click()
    await expect(lib.get_by_role("button",name="防删锁与迁移",exact=True)).to_be_visible()
    await page.keyboard.press("Escape")
    await task.click()
    task_dlg=page.get_by_role("dialog",name=re.compile("任务"))
    await expect(task_dlg).to_be_visible()
    await task_dlg.get_by_role("button",name=re.compile("关闭|返回")).first.click()
    ok("library commands on left, keyboard-accessible address sort/view, global header search and task log")

    rows=lib.locator(".lib-project-list-row")
    cover=rows.filter(has_text="春日试样").first
    placeholder=rows.filter(has_text="排版草稿").first
    await expect(cover).to_be_visible()
    img=cover.locator("img")
    await expect(img).to_be_visible()
    await page.wait_for_function("()=>[...document.querySelectorAll('.lib-link img')].some(i=>i.complete&&i.naturalWidth>0)")
    assert await img.evaluate("i=>i.naturalWidth") > 0
    await expect(placeholder).to_be_visible()
    await expect(placeholder.locator("img")).to_have_count(0)
    assert await placeholder.locator(".lib-project-cover svg, .lib-project-cover .fl-fmt-fallback, .lib-project-cover .fl-folder-glyph").count()
    await expect(cover).to_have_attribute("aria-pressed","true")
    sidequery=lib.locator('input[placeholder*="筛选项目名"]')
    if await sidequery.count():
        await sidequery.fill("排版草稿")
        await expect(placeholder).to_be_visible()
        await expect(cover).to_have_count(0)
        await expect(query).to_have_value("")
        await sidequery.fill("")
        await expect(cover).to_be_visible()
    ok("real image decoding for known project cover; explicit nonbroken fallback for missing cover")

    await expect(lib.locator('.fl-fb-root input[placeholder*="搜索"]')).to_have_count(0)
    row=lib.locator("section + section > .fl-fb-group-title-row").first
    await expect(row).to_be_visible()
    dashed=await row.evaluate("e=>[e,...e.querySelectorAll('*')].some(x=>['::before','::after',null].some(p=>{let c=getComputedStyle(x,p);return [c.borderTopStyle,c.borderBlockStartStyle].includes('dashed')}))")
    assert dashed, "missing dashed group marker"
    await query.fill("验收说明")
    await expect(lib.locator("[data-marquee-key]").filter(has_text="验收说明").first).to_be_visible()
    await expect(lib.locator('[data-marquee-key]').filter(has_text="彩页示意")).to_have_count(0)
    await query.fill("")
    await expect(lib.locator('[data-marquee-key]').filter(has_text="彩页示意").first).to_be_visible()
    ok("title search filters actual current-project files; type/folder groups have dashed separators")

    info=lib.locator(".lib-project-inspector")
    for label in ("项目概览","归档仓","索引与缩略图"):
        await expect(info.locator(f'section[aria-label="{label}"]')).to_be_visible()
    for label in ("项目资料与标签","AI 提取与记录"):
        section=info.locator("summary").filter(has_text=label)
        await ensure_disclosure(section)
    await info.locator('section[aria-label="项目概览"]').scroll_into_view_if_needed()
    await page.screenshot(path=out/"library-detail-wide.png")
    archive=lib.locator(".archive-panel")
    await expect(archive).to_be_visible()
    await expect(archive.get_by_text(re.compile("防删锁已开启"))).to_be_visible()
    # Only expand/inspect controls, never execute lock, delete, extract, mount, recover, or update.
    await expand_for(archive,archive.get_by_role("button",name="解除防删锁",exact=True,include_hidden=True))
    lock=archive.get_by_role("button",name="解除防删锁",exact=True)
    await expect(lock).to_be_visible()
    for label in ("只读挂载","挂载全部版本","全部检出（保留归档）","退出归档","校验完整性","从归档重建清单","导出归档包","清理过期缩略图","坏包抢救","迁移旧 .folio-meta 数据"):
        c=archive.get_by_role("button",name=label,exact=True,include_hidden=True)
        assert await c.count()>=1,label
        await expand_for(archive,c.first)
        await expect(c.first).to_be_visible()
        if label=="退出归档": assert "danger" in ((await c.first.get_attribute("class")) or "").split(), "danger styling lost"
    # Don't leave disclosures expanded when switching project.
    for node in reversed(await archive.locator("details[open] > summary").all()):
        if await node.is_visible(): await node.click()
    await placeholder.click()
    await expect(archive.get_by_role("button",name="归档",exact=True)).to_be_visible()
    partial=rows.filter(has_text="部分保护").first
    await partial.click()
    await expect(archive.get_by_text(re.compile("防删锁只部分生效"))).to_be_visible()
    unknown=rows.filter(has_text="待核项目").first
    await unknown.click()
    await expect(archive.get_by_text(re.compile("防删锁状态待核验"))).to_be_visible()
    for button in ("立即核验权限","开启防删锁","解除防删锁"):
        await expect(archive.get_by_role("button",name=button,exact=True)).to_be_visible()
    await page.set_viewport_size(dict(width=960,height=640))
    await expect(query).to_be_visible()
    assert (await ui.geometry(query))["right"]<=960
    lockheading=archive.get_by_text(re.compile("防删锁状态待核验"))
    await lockheading.scroll_into_view_if_needed()
    await page.screenshot(path=out/"library-detail-960.png")
    ok("archive inspector hierarchy; locked, partial, unknown and unarchived; actions reachable without executing them")
    await lib.get_by_role("button",name="返回项目卡片",exact=True).click()
    await expect(query).to_be_editable()
    await query.fill("排版草稿")
    await expect(lib.get_by_text("20260203 排版草稿",exact=True).first).to_be_visible()
    await expect(lib.get_by_text("20260102 春日试样",exact=True)).to_have_count(0)
    await query.fill("")
    await expect(lib.get_by_text("20260102 春日试样",exact=True).first).to_be_visible()
    allfiles=lib.get_by_role("button",name="搜项目",exact=True)
    await allfiles.click()
    await query.fill("彩页示意")
    await expect(lib.get_by_text("彩页示意.jpg",exact=True).first).to_be_visible()
    await expect(lib.get_by_text("验收说明.txt",exact=True)).to_have_count(0)
    await query.fill("")
    await lib.get_by_role("button",name="搜全库文件",exact=True).click()
    ok("overview cards and all-library files use title search, reset restores results")
    for space in ("项目库","浏览","项目"):
        await page.get_by_label("工作空间").get_by_role("button",name=space,exact=True).click()
        entry=header.get_by_role("button",name=re.compile("全局搜索"))
        await entry.click()
        dlg=page.get_by_role("dialog",name="全局搜索")
        await expect(dlg).to_be_visible()
        omnibox=dlg.get_by_role("textbox")
        await omnibox.fill("全局演示")
        await expect(dlg.locator("[data-omni-idx]").filter(has_text="全局演示.txt")).to_be_visible(timeout=7000)
        if space=="项目库": await page.screenshot(path=out/"library-global-search.png")
        await omnibox.press("Escape")
        await expect(dlg).to_have_count(0)
    ok("same titlebar global search opens across all three workspaces, displays synthetic indexed result, Escape preserves workspace")
    calls=await page.evaluate("window.__libraryUiTestHost")
    archive_ops=sorted({action for cmd,action in calls if cmd=="library:archive"})
    allowed={"status","lockStatus","mounts","inspect","stats","mountStatus","mountInfos"}
    assert all(a in allowed for a in archive_ops),archive_ops
    ok("archived/locked, partial, unknown and unarchived states; actions reachable without executing writes; narrow header",readOnlyArchiveCalls=archive_ops)
    assert not layout_issues, layout_issues


async def ensure_disclosure(summary):
    await expect(summary).to_be_visible()
    ancestor=summary.locator("..")
    before=await ancestor.evaluate("e=>e.open")
    await summary.click()
    assert (await ancestor.evaluate("e=>e.open"))!=before
    await summary.click()


async def expand_for(scope, locator):
    # get_by_role hides semantic descendants of collapsed <details> by default;
    # callers that probe closed sections pass include_hidden=True locators.
    if not await locator.count(): return
    keys=await locator.evaluate("""e=>{const ds=[];let d=e.parentElement;while(d){if(d.localName==='details'&&!d.open)ds.unshift(d.querySelector('summary').textContent.trim());d=d.parentElement}return ds}""")
    for key in keys:
        await scope.locator("summary").filter(has_text=key).first.click()


if __name__=="__main__":
    ui.exercise=exercise
    asyncio.run(ui.browser_only())
