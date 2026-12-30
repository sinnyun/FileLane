"""Targeted Windows WebView2 acceptance: drag a canvas file onto a nested directory.
Usage: python scripts/test-canvas-subfolder-drop-isolated.py
Optional --compare-hmr captures a baseline and waits for retest.ready in its printed
TEMP evidence directory before testing the same executable with a fresh fixture.
No external/OLE drop is simulated: actual pointer down/move/up goes to native WebView2.
"""
import argparse
import asyncio
import hashlib
import importlib.util
import json
from pathlib import Path
import sys
import time

sys.dont_write_bytecode = True
options = argparse.ArgumentParser(description=__doc__)
options.add_argument("--compare-hmr", action="store_true")
args = options.parse_args()
here = Path(__file__).resolve().parent

def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, here/filename)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module

guard = load("guard_subdrop", "test-public-archive-isolated.py")
original_args = sys.argv
try:
    sys.argv = [sys.argv[0]]
    ui = load("grid_subdrop", "test-folder-workbench-expanded-isolated.py")
finally:
    sys.argv = original_args

records = []
paths = []
permitted = {}

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else None

def fixtures(out):
    for index in (0, 1):
        root = out/("baseline" if index == 0 else "result")
        parent = root/"parent"
        sub = parent/"target"
        sub.mkdir(parents=True)
        for name in ["cancel.txt","copy.txt","move.txt","conflict.txt","extra.txt"]:
            (parent/name).write_bytes(("source:"+name).encode())
        (sub/"conflict.txt").write_bytes(b"different destination bytes")
        (sub/"specimen.txt").write_bytes(b"specimen")
        layout = dict(version=1,width=880,height=550,root=ui.pane("pane-A",parent),closed={},returns={})
        item = ui.folder_node("pane-A","parent",parent,0,0,880,550)
        rec = ui.make_record(root,"SubDrop " + str(index),"subdrop-"+str(index),[item],layout,[])
        records.append(rec)
        paths.append(parent)
    ui.FIXTURE.update(primary=records[0], secondary=records[1])
    return records[0], out

def fingerprint(out):
    return {str(p.relative_to(out)):sha(p) for src in paths for p in src.rglob("*") if p.is_file()}

def verify(before, after):
    expected = dict(before)
    for path, digest in permitted.items():
        if digest is None:
            expected.pop(path, None)
        else:
            expected[path] = digest
    assert after == expected, f"unexpected file mutations: {before=} {after=} {expected=}"

async def init(page, index, initial=False):
    if initial:
        await page.evaluate("(r)=>localStorage.setItem('filelane:projects:v1',JSON.stringify(r))",records)
        await page.reload(wait_until="domcontentloaded")
        await page.get_by_title("项目",exact=True).first.click(timeout=30000)
    await ui.open_record(page, records[index], initial=False)
    fit=page.locator(".react-flow__controls-fitview")
    if await fit.count() and await fit.first.is_visible():
        await fit.first.click()
    await ui.stable_camera(page)

async def run_case(page, out, index, action, name, pane_id=None):
    parent=paths[index]; sub=parent/"target"
    node = page.locator('.react-flow__node[data-id="pane-A"]')
    src=node.locator('[data-wb-file-path]').filter(has_text=name).first
    await src.wait_for(state="visible",timeout=20000)
    target=(node.locator('[data-child-kind="folder"][data-project-folder]').first if pane_id is None
            else page.locator('.react-flow__node[data-id="'+pane_id+'"] .fl-rf-folder-content').first)
    await target.wait_for(state="visible")
    sx,sy=await ui.point(src.locator('.fl-rf-folder-tile-thumb').first)
    tx,ty=await ui.point(target)
    hit=await page.evaluate("""([x,y])=>{const el=document.elementFromPoint(x,y);return {card:el?.closest('[data-child-kind]')?.getAttribute('data-project-folder'),pane:el?.closest('.react-flow__node')?.getAttribute('data-id')}}""",[tx,ty])
    if pane_id is None: assert hit["card"] and Path(hit["card"])==sub, f"obscured card {hit}"
    else: assert hit["pane"]==pane_id, f"obscured pane {hit}"
    before = [sha(parent/name),sha(sub/name)]
    await ui.drag(page,(sx,sy),(tx,ty))
    dialog=page.get_by_role("dialog",name="跨分区文件操作")
    try:
        await dialog.wait_for(timeout=3500)
        visible=True
    except Exception:
        visible=False
    evidence=dict(name=name,action=action,actualPointerTarget=hit,confirmation=visible,
                  diskBefore=before, diskAtRelease=[sha(parent/name),sha(sub/name)])
    assert evidence["diskAtRelease"]==before, "disk changed on pointer release before explicit consent"
    if visible:
        evidence["confirmationText"]=await dialog.inner_text()
        evidence["destinationShown"]=str(sub).lower() in evidence["confirmationText"].lower().replace("/","\\")
        await page.screenshot(path=out/f"{index}-{action}-{name}-confirm.png")
        await dialog.get_by_role("button",name={"cancel":"取消","move":"移动到此处","copy":"复制到此处"}[action],exact=True).click()
        if action == "move" and before[1] is None:
            deadline=time.monotonic()+12
            while time.monotonic()<deadline and (parent/name).exists(): await page.wait_for_timeout(100)
        elif action == "copy" and before[1] is None:
            deadline=time.monotonic()+12
            while time.monotonic()<deadline and not (sub/name).exists(): await page.wait_for_timeout(100)
        else:
            await page.wait_for_timeout(750)
    evidence["diskAfter"]=[sha(parent/name),sha(sub/name)]
    print("DROP",json.dumps(evidence, ensure_ascii=True),flush=True)
    return evidence

async def check(page,out,record):
    if args.compare_hmr:
        await init(page,0,True)
        old=await run_case(page,out,0,"cancel","cancel.txt")
        (out/"baseline-drop.json").write_text(json.dumps(old,indent=2),encoding="utf8")
        print("BASELINE captured; waiting for",out/"retest.ready",flush=True)
        for _ in range(1200):
            if (out/"retest.ready").is_file(): break
            await page.wait_for_timeout(1000)
        else: raise TimeoutError("No explicit HMR retest release")
        # A hot update may keep React state or reload the frontend; reselect project.
        await init(page,1,True)
    else: await init(page,1,True)
    results=[]
    for action,name in [("cancel","cancel.txt"),("copy","copy.txt"),("move","move.txt"),("copy","conflict.txt")]:
        data=await run_case(page,out,1,action,name)
        results.append(data)
        (out/"nested-drop-results.json").write_text(json.dumps(results,indent=2),encoding="utf8")
        src=paths[1]/name; dest=src.parent/"target"/name
        before=data["diskBefore"]
        assert data["confirmation"] and data["destinationShown"], "missing or incorrect child-folder confirmation"
        if action=="cancel" or before[1] is not None: assert data["diskAfter"]==before
        else:
            assert data["diskAfter"]==[None if action=="move" else before[0],before[0]]
            permitted[str(dest.relative_to(out))]=before[0]
            if action=="move": permitted[str(src.relative_to(out))]=None
    parent=page.locator('.react-flow__node[data-id="pane-A"]')
    parent_card=parent.locator('[data-child-kind="folder"][data-project-folder]').first
    await parent.locator('[data-wb-file-path]').filter(has_text='move.txt').first.wait_for(state="detached",timeout=12000)
    await parent_card.dblclick()
    child=page.locator('.react-flow__node:not([data-id="pane-A"])').filter(has=page.locator('[data-grid-drop-folder]')).first
    await child.wait_for(state="visible",timeout=12000)
    child_id=await child.get_attribute("data-id")
    for name in ("copy.txt","move.txt"):
        await child.locator('[data-wb-file-path]').filter(has_text=name).first.wait_for(state="visible",timeout=12000)
    fit=page.locator(".react-flow__controls-fitview")
    if await fit.count() and await fit.first.is_visible():
        await fit.first.click()
    await ui.stable_camera(page)
    expanded=await run_case(page,out,1,"move","extra.txt",child_id)
    results.append(expanded)
    (out/"nested-drop-results.json").write_text(json.dumps(results,indent=2),encoding="utf8")
    assert expanded["confirmation"] and expanded["diskAfter"]==[None,expanded["diskBefore"][0]]
    permitted[str((paths[1]/"extra.txt").relative_to(out))]=None
    permitted[str((paths[1]/"target/extra.txt").relative_to(out))]=expanded["diskBefore"][0]
    await child.locator('[data-wb-file-path]').filter(has_text="extra.txt").first.wait_for(state="visible",timeout=12000)
    await parent.locator('[data-wb-file-path]').filter(has_text="extra.txt").first.wait_for(state="detached",timeout=12000)
    await page.screenshot(path=out/"result-native-folder-views.png")

if __name__ == "__main__":
    guard.host.fixture=fixtures
    guard.host.fingerprints=fingerprint
    guard.host.verify_source_files=verify
    guard.host.exercise=check
    guard.host.PASS_MESSAGE="PASS native folder-card and expanded-pane drops, confirmation, copy/move/cancel, collision, parent/child contents"
    asyncio.run(guard.guarded_main())
