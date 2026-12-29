"""Real width-fitted middle filename ellipsis and local marquee Escape regression."""
import asyncio
import importlib.util
import hashlib
import json
from pathlib import Path
import re
import shutil
import sys
import tempfile
import time

from playwright.async_api import expect

sys.dont_write_bytecode=True
HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("private_marquee_test",HERE/"test-file-marquee-isolated.py")
mq=importlib.util.module_from_spec(spec);spec.loader.exec_module(mq)
RUN=None
NAMES=(
 "00_2026年度品牌主视觉深化设计_完整可编辑设计源稿_复核确认交付最终版本_高分辨率文档.txt",
 "01_this_is_an_extremely_long_mixed_filename_for_final_project_delivery_review_v20261229.md",
 "02_中文English混合素材_蓝金光效设计优化参考_最终验收修订版_附带信息.json",
)
SHORT="短.txt"


def fixture(out):
    global RUN
    RUN=out.resolve()
    record,sources=mq.fixture(out)
    for p in (record["left"],record["managed"],record["free"]):
        for name in NAMES+(SHORT,):
            (p/name).write_text("synthetic filename regression: "+name,encoding="utf8")
    p=Path(record["project"]["workspaceFilePath"])
    doc=json.loads(p.read_text(encoding="utf8"))
    mark=record["managed"]/NAMES[0]
    doc["items"][0]["metadata"].update(workingOpen=True,workingHeight=170,
        workingFiles=json.dumps([dict(id="qa-long-focus",path=str(mark),name=mark.name,
            kind="file",size=mark.stat().st_size,mtimeMs=0,mimeType="text/plain")],ensure_ascii=False))
    file=record["free"]/NAMES[2]
    doc["items"].append(dict(id="long-file-node",kind="file",title=file.name,sourcePath=str(file),
        mimeType="text/plain",archiveSource=None,position=dict(x=0,y=495),
        size=dict(width=190,height=135),rotation=0,zIndex=1,parentGroupId=None,
        displayUrl=None,loadedLod="lod0",metadata={}))
    p.write_text(json.dumps(doc,ensure_ascii=False),encoding="utf8")
    return record,sources


def label(scope,name):
    return scope.locator(f'.fl-middle-ellipsis[aria-label="{name}"]').first


async def visible_text(scope,name,require_middle=False):
    l=label(scope,name)
    await expect(l).to_be_visible(timeout=15000)
    await l.scroll_into_view_if_needed()
    # ResizeObserver/font measurement is batched; wait for the actual visual text.
    for _ in range(35):
        shown=(await l.inner_text()).replace("\n","").strip()
        if shown and ((not require_middle) or "…" in shown):break
        await asyncio.sleep(.08)
    title=await l.get_attribute("title")
    aria=await l.get_attribute("aria-label")
    assert aria==name and title and name in title,(name,aria,title)
    if shown==name:
        assert not require_middle,(name,shown)
    else:
        assert shown.count("…")==1,(name,shown)
        start,end=shown.split("…")
        assert start and end and name.startswith(start) and name.endswith(end),(name,shown)
        assert end.endswith(name[name.rfind("."):]),(name,shown)
    return shown,await l.evaluate("e=>e.clientWidth")


async def by_range(page,loc,key):
    await loc.focus()
    await page.keyboard.press(key)
    await page.wait_for_timeout(500)


async def browser_labels(page,out,record):
    # The existing real browser pointer runner also proves Escape now works
    # when the shared helper listens only on its focused local root.
    await mq.browser_case(page,out,record)
    browser=page.get_by_test_id("browser-workspace")
    left=browser.locator(".fl-bw-pane").first
    await left.get_by_role("button",name="网格",exact=True).click()
    slider=left.get_by_role("slider",name="文件大小缩放")
    await by_range(page,slider,"Home")
    narrow={}
    for name in NAMES:
        narrow[name]=await visible_text(left,name,True)
    assert (await visible_text(left,SHORT))[0]==SHORT
    await mq.browser_content_screenshot(page,browser,out/"ellipsis-01-browser-narrow-grid.png")
    await by_range(page,slider,"End")
    wide=await visible_text(left,NAMES[1])
    assert wide[1]>narrow[NAMES[1]][1] and len(wide[0])>len(narrow[NAMES[1]][0]),(narrow,wide)
    await mq.browser_content_screenshot(page,browser,out/"ellipsis-02-browser-wide-grid.png")
    # Ordinary detail/list labels continue to hold the complete semantic name.
    for mode in ("详情","列表"):
        await left.get_by_role("button",name=mode,exact=True).click()
        await visible_text(left,NAMES[0])
        await visible_text(left,NAMES[1])
        await mq.browser_content_screenshot(page,browser,out/("ellipsis-03-browser-details.png" if mode=="详情" else "ellipsis-04-browser-list.png"))
    await left.get_by_role("button",name="网格",exact=True).click()
    await by_range(page,slider,"Home")
    item=left.locator(f'[data-marquee-key$="{NAMES[0]}"]')
    await expect(item).to_be_visible()
    key=await item.get_attribute("data-marquee-key")
    assert Path(key).resolve()==(record["left"]/NAMES[0]).resolve(),key
    await item.click()
    await expect(item).to_have_attribute("aria-pressed","true")
    print("NATIVE filename browser: actual narrow middle + extension, wide label reveals more, details/list, full accessibility/tooltip and path",flush=True)


async def canvas_labels(page,out,record):
    p=record["project"]
    await page.evaluate("(r)=>localStorage.setItem('filelane:projects:v1',JSON.stringify([r]))",p)
    await page.reload(wait_until="domcontentloaded")
    await page.get_by_label("工作空间").get_by_role("button",name="项目",exact=True).click(timeout=30000)
    await page.locator(".fl-project-home").get_by_text(p["name"],exact=True).first.click()
    await page.get_by_test_id("workbench-root").wait_for(timeout=30000)
    managed=page.locator('.react-flow__node[data-id="managed"]')
    free=page.locator('.react-flow__node[data-id="free"]')
    main=free.locator(".fl-rf-folder-body .fl-rf-folder-grid--virtual").first
    await expect(main).to_be_visible(timeout=15000)
    await expect(main.locator("[data-grid-key]").first).to_be_visible(timeout=15000)
    cam=await mq.camera(page);doc_before=mq.document(p)
    plan=await mq.plan_drag(main,"[data-grid-key]",2)
    await mq.gesture(page,plan)
    await mq.wait_selected(main,"[data-grid-key]","folder",plan["keys"])
    cancel=await mq.plan_drag(main,"[data-grid-key]",1,exclude=plan["keys"])
    await mq.gesture(page,cancel,cancel=True)
    await mq.wait_selected(main,"[data-grid-key]","folder",plan["keys"])
    assert mq.pose(mq.document(p),"free")==mq.pose(doc_before,"free") and await mq.camera(page)==cam
    # A marked long name in the Focus pane and ordinary main-grid titles.
    await visible_text(managed.locator(".fl-working"),NAMES[0],True)
    slider=free.get_by_role("slider",name="自由文件夹 缩略图大小")
    await by_range(page,slider,"Home")
    for _ in range(6):await page.keyboard.press("ArrowRight")
    await page.wait_for_timeout(400)
    narrow=await visible_text(free,NAMES[1],True)
    await page.screenshot(path=out/"ellipsis-05-canvas-narrow.png")
    await by_range(page,slider,"End")
    wide=await visible_text(free,NAMES[1])
    assert wide[1]>narrow[1] and len(wide[0])>len(narrow[0]),(wide,narrow)
    await page.screenshot(path=out/"ellipsis-06-canvas-wide.png")
    file_node=page.locator('.react-flow__node[data-id="long-file-node"]')
    await visible_text(file_node,NAMES[2])
    # Canvas zoom changes screen scale but must not substitute a tail-only name.
    await page.locator(".react-flow__controls-zoomout").click()
    await page.wait_for_timeout(400)
    await visible_text(free,NAMES[1])
    await visible_text(file_node,NAMES[2])
    await page.screenshot(path=out/"ellipsis-07-canvas-zoom.png")
    after=mq.document(p)
    node=next(i for i in after["items"] if i["id"]=="long-file-node")
    assert node["title"]==NAMES[2] and Path(node["sourcePath"]).resolve()==(record["free"]/NAMES[2]).resolve()
    print("NATIVE filename canvas: main and Focus, variable thumbnail width, file-node/zoom; scoped Escape cancels and original title/path retained",flush=True)


def fingerprints(directory):
    return {str(p.relative_to(directory)):hashlib.sha256(p.read_bytes()).hexdigest()
            for p in directory.rglob('*') if p.is_file() and '.filelane' not in p.relative_to(directory).parts}


async def exercise(page,out,record):
    await browser_labels(page,out,record)
    await canvas_labels(page,out,record)


def main():
    launcher_spec=importlib.util.spec_from_file_location("isolated_launcher",HERE/"test-folder-focus-isolated.py")
    launcher=importlib.util.module_from_spec(launcher_spec);launcher_spec.loader.exec_module(launcher)
    launcher.fixture=fixture;launcher.fingerprints=fingerprints;launcher.exercise=exercise
    version_group=None
    focus_browser=None
    if "--with-version-group" in sys.argv[1:]:
        vg_spec=importlib.util.spec_from_file_location("private_version_group_test",HERE/"test-version-group-framed-isolated.py")
        version_group=importlib.util.module_from_spec(vg_spec);vg_spec.loader.exec_module(version_group)
    if "--with-focus-browser" in sys.argv[1:]:
        fb_spec=importlib.util.spec_from_file_location("private_focus_browser_test",HERE/"test-folder-focus-browser-isolated.py")
        focus_browser=importlib.util.module_from_spec(fb_spec);fb_spec.loader.exec_module(focus_browser)
    if version_group is not None or focus_browser is not None:
        def combined_fixture(out):
            names,_=fixture(out);record={"names":names}
            if version_group is not None:record["versions"],_=version_group.fixture(out)
            if focus_browser is not None:record["focus"],_=focus_browser.fixture(out)
            return record,out.resolve()
        def combined_hashes(root):
            hashes={"names":fingerprints(root/"marquee-fixtures")}
            if version_group is not None:hashes["versions"]=version_group.fingerprints(root/"version-fixtures")
            if focus_browser is not None:hashes["focus"]=focus_browser.fingerprints(root/"focus-fixtures")
            return hashes
        async def combined_exercise(page,out,record):
            failures=[]
            baseline=combined_hashes(out)
            cases=[]
            if "--skip-browser-labels" not in sys.argv[1:]:cases.append(("browser-filename",browser_labels,record["names"]))
            if '--skip-canvas-labels' not in sys.argv[1:]:cases.append(("canvas-filename",canvas_labels,record["names"]))
            if version_group is not None:cases.append(("version-group",version_group.exercise,record["versions"]))
            if focus_browser is not None:cases.append(("focus-browser",focus_browser.exercise,record["focus"]))
            for label,fn,data in cases:
                try:await fn(page,out,data)
                except Exception as exc:
                    print("NATIVE CASE FAILED",label,repr(exc),flush=True)
                    await page.screenshot(path=out/f"{label}-diagnostic.png")
                    failures.append(f"{label}: {exc!r}")
                finally:
                    if combined_hashes(out)!=baseline:failures.append(f"{label}: source path/SHA changed")
                    else:print("NATIVE SOURCE PATH+SHA unchanged",label,flush=True)
            if failures:raise AssertionError("; ".join(failures))
        launcher.fixture=combined_fixture;launcher.fingerprints=combined_hashes;launcher.exercise=combined_exercise

    launcher.PASS_MESSAGE="PASS real middle ellipsis, width changes and local marquee cancellation; source path/hash invariance"
    asyncio.run(launcher.main())
    if RUN is not None:
        dst=HERE.parent/"docs"/"filename-ellipsis-evidence";dst.mkdir(exist_ok=True)
        for p in RUN.glob("ellipsis-*.png"):shutil.copy2(p,dst/p.name)
        if version_group is not None:version_group.save_evidence(RUN)
        if focus_browser is not None:focus_browser.save_evidence(RUN)
        if RUN.parent!=Path(tempfile.gettempdir()).resolve() or not RUN.name.startswith("filelane-focus-acceptance-"):
            raise RuntimeError("Refusing cleanup outside unique native fixture")
        for _ in range(30):
            try:shutil.rmtree(RUN);break
            except PermissionError:time.sleep(.5)
        else:print("Private filename fixture retained:",RUN,flush=True)


if __name__=="__main__":main()
