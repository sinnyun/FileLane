"""Isolated FileLane studio acceptance: private browser, temporary synthetic project and Rust test bridge.
Run 'python scripts/test-tracedraw-studio-visual.py --help'. Never opens a desktop window.
"""
import argparse
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import urllib.request

from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parent.parent
FLAGS = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
REGIONS = ["物料列表", "版式预览", "当前物料设置"]
KERNEL_HOOK = """
window.studioTestKernel = kernel;
const register = (cmd, op) => kernel.bridge.setMockHandler(cmd, (args={}) => window.studioCall({ ...args, ...(op ? {op} : {}) }));
const asUrl = kernel.bridge.toAssetUrl.bind(kernel.bridge);
kernel.bridge.toAssetUrl = (path, revision) => (path === window.studioAsset || (String(path).startsWith(window.studioArchive) && String(path).endsWith(".png"))) ? "/__studio_fixture?path="+encodeURIComponent(path) : asUrl(path, revision);
register('public-archive:load', 'init');
register('public-archive:save', 'save');
register('public-archive:inspect-file');
register('tracedraw:batch-generate');
register('tracedraw:preview-layout', 'proof');
kernel.bridge.setMockHandler('host:pick-directory', () => ({path: window.studioRoot}));
kernel.bridge.setMockHandler('public-archive:pick-file', ({kind}) => {
  const path = kind === 'asset' ? window.studioAsset : window.studioTemplate;
  return path ? {cancelled:false, path} : {cancelled:true};
});
return kernel;
"""
def argparser():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--bridge-exe", type=Path, required=True, help="FileLane libtest binary containing temporary_browser_bridge from the current checkout")
    p.add_argument("--chromium", type=Path, help="Installed chromium headless shell; defaults to Playwright's executable")
    return p

class Session:
    def __init__(self, work, bridge, create_project=True):
        self.work = work
        self.project = work / "project"
        if create_project:
            self.project.mkdir()
        self.bridge = bridge
        self.events = []
        self.checks = []
        self.lock = threading.Lock()
        self.fail_next = None
        self.asset = work / "asset.png"
        tile = Image.new("RGB", (640,420), "#12A679")
        ImageDraw.Draw(tile).rectangle((230,55,580,340), fill="#F05C33")
        tile.save(self.asset)

    def check(self, title, condition=True, **evidence):
        if not condition:
            raise AssertionError(f"{title}: {evidence}")
        self.checks.append({"check": title, **evidence})
        print("PASS", title, json.dumps(evidence, ensure_ascii=False)[:300], flush=True)

    def call(self, req):
        op = req.get("op", "inspect" if "path" in req else "batch")
        with self.lock:
            self.events.append(op)
            if op == self.fail_next:
                self.fail_next = None
                raise RuntimeError("synthetic acceptance error: retry required")
            if op == "batch":
                self.validate_batch(req)
            if op == "inspect":
                assert Path(req["path"]).resolve().is_relative_to(self.work)
            result = self.work / "result.json"
            if result.exists():
                result.unlink()
            (self.work / "input.json").write_text(json.dumps(req, ensure_ascii=True), encoding="utf8")
            run = subprocess.run([str(self.bridge), "temporary_browser_bridge", "--ignored", "--nocapture"], env={**os.environ, "FL_BROWSER_TMP":str(self.work)}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=90, creationflags=FLAGS)
            if run.returncode or not result.exists():
                raise RuntimeError(run.stdout.decode("utf8",errors="replace")[-1800:])
            return json.loads(result.read_text(encoding="utf8"))

    def validate_batch(self, req):
        assert Path(req["projectRoot"]) == self.project
        assert all(not row["enabled"] or (row["outputFormat"] == "tracedraw" and row["saveToProject"]) for row in req["rows"]), "Window-mode and external paths are never executed"

    def report(self, error=None):
        path = self.work / "results.json"
        path.write_text(json.dumps({"checks":self.checks,"bridgeOperations":self.events,"error":error}, ensure_ascii=False, indent=2), encoding="utf8")
        print(path, flush=True)

def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1",0))
        return s.getsockname()[1]

def startup(work):
    # Private port and optimization cache, no edits to src and no connection to a developer's Vite server.
    port = free_port()
    url = f"http://127.0.0.1:{port}"
    js = "import{createServer}from'vite';let s=await createServer({optimizeDeps:{include:['@xyflow/system']},cacheDir:process.env.FL_TEST_CACHE,server:{host:'127.0.0.1',port:Number(process.env.FL_TEST_PORT),strictPort:true,open:false}});await s.listen();"
    log = (work / "vite.log").open("wb")
    proc = subprocess.Popen([shutil.which("node"),"--input-type=module","--eval",js], cwd=ROOT, env={**os.environ,"FL_TEST_PORT":str(port),"FL_TEST_CACHE":str(work / "vite-cache")}, stdout=log, stderr=subprocess.STDOUT, creationflags=FLAGS)
    try:
        for _ in range(120):
            if proc.poll() is not None:
                raise RuntimeError((work/"vite.log").read_text(errors="replace")[-2000:])
            try:
                with urllib.request.urlopen(url,timeout=0.4) as r:
                    if r.status == 200:
                        return proc,log,url
            except OSError:
                pass
            time.sleep(.3)
        raise RuntimeError("Private Vite server did not start")
    except BaseException:
        proc.terminate()
        proc.wait()
        log.close()
        raise

def install_page(page, session, url, hook=KERNEL_HOOK):
    s = session
    page.set_default_timeout(6500)
    page.expose_function("studioCall", s.call)
    inject = "Object.assign(window," + json.dumps({"studioRoot":str(s.project), "studioAsset":str(s.asset), "studioArchive":str(s.work/"archive"/"files")}) + ")"
    page.add_init_script(inject)
    def transform(route):
        response = route.fetch(timeout=45000)
        body = response.text()
        if "/src/App.tsx" in route.request.url:
            assert "return kernel;" in body
            body = body.replace("return kernel;", hook, 1)
            assert "useState(createBootedKernel);" in body
            body = body.replace("useState(createBootedKernel);", "useState(createBootedKernel);window.studioTestKernel=kernel;")
        else:
            # Only enable the public archive's native storage UI in the test; other services stay sandboxed.
            body = body.replace("ctx.bridge.isTauri()", "true")
        route.fulfill(response=response, body=body)
    page.route(re.compile(r"/src/(App|plugins/feature-public-archive/(components/PublicArchivePanel|logic/store))\.tsx?(\?.*)?$"), transform)
    def fixture_media(route):
        from urllib.parse import urlsplit, parse_qs
        src=Path(parse_qs(urlsplit(route.request.url).query)["path"][0]).resolve(strict=True)
        if src != s.asset and not src.is_relative_to((s.work/"archive"/"files").resolve()):
            route.abort()
            return
        assert src.suffix.lower()==".png" and src.stat().st_size<1000000
        route.fulfill(content_type="image/png",body=src.read_bytes())
    page.route("**/__studio_fixture?*",fixture_media)
    # Public-archive item thumbnails use Browser bridge's fallback URL in preview mode.
    def allow_request(route):
        u = route.request.url
        if u.startswith(url+"/") or u.startswith(("data:","blob:","about:")):
            route.continue_()
        else:
            route.abort()
    page.context.route("**/*", allow_request)
    errors=[]
    page.on("pageerror",lambda e: errors.append(str(e)[:1000]))
    page.goto(url,wait_until="domcontentloaded",timeout=45000)
    page.wait_for_load_state("networkidle",timeout=45000)
    page.evaluate("() => {" + hook.replace("return kernel;", "").replace("window.studioTestKernel = kernel;", "const kernel=window.studioTestKernel;") + "}")
    return errors

def run(page, session, url):
    s = session
    errors = install_page(page, s, url)
    btn=lambda text: page.get_by_role("button",name=text,exact=True)
    click=lambda text: btn(text).first.click()
    field=lambda text: page.get_by_label(text,exact=True)
    state="window.studioTestKernel.state.getState()"
    plans=lambda: page.evaluate(f"{state}.intelligence?.plannedMaterials || []")
    def fitted():
        info = page.locator(".sc-proof").evaluate("""i => {
            const v=i.closest('.sc-viewport'), b=v.getBoundingClientRect(), r=i.getBoundingClientRect(), f=getComputedStyle(i).objectFit;
            const scale=Math.min(r.width / i.naturalWidth,r.height / i.naturalHeight);
            const w=f==='contain'?i.naturalWidth*scale:r.width,h=f==='contain'?i.naturalHeight*scale:r.height;
            const left=r.x+(r.width-w)/2,top=r.y+(r.height-h)/2;
            return {w,h,left,top,viewportW:v.clientWidth,viewportH:v.clientHeight,visible:
            left>=b.x-2 && top>=b.y-2 && left+w<=b.right+2 && top+h<=b.bottom+2 && v.scrollHeight<=v.clientHeight+2 && v.scrollWidth<=v.clientWidth+2};
        }""")
        return info
    def graph():
        return {r:page.get_by_role("region",name=r,exact=True).bounding_box() for r in REGIONS}
    def screenshot(name):
        for _ in range(6):
            toast=btn("关闭通知").first
            if not toast.is_visible(): break
            toast.click(timeout=1500)
        page.screenshot(path=s.work/name, mask=[page.locator(".fl-studio-context span[title]")], mask_color="#555b68")
    def paper():
        return page.locator(".sc-sheet")
    def dims_ok(size, desktop):
        page.set_viewport_size({"width":size[0],"height":size[1]})
        page.wait_for_timeout(170)
        boxes=graph()
        assert all(b and b["height"]>45 and b["width"]>95 for b in boxes.values()), boxes
        if desktop:
            a,b,c=boxes.values()
            assert a["x"]+a["width"] <= b["x"]+3 and b["x"]+b["width"]<=c["x"]+3, boxes
            assert min(b["height"] for b in boxes.values())>160, boxes
        else:
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+2")
        s.check(f"layout {size[0]}x{size[1]}",boxes={r:{k:round(v) for k,v in b.items()} for r,b in boxes.items()})
        screenshot(f"studio-{size[0]}.png")
    def render(name, must_include_asset=False):
        filelist=lambda: {f.relative_to(s.project).as_posix():f.stat().st_size for f in s.project.rglob("*") if f.is_file()}
        pre=filelist()
        existing=plans()
        click("实际预览")
        image=page.get_by_alt_text("TraceDraw 实际预览",exact=True)
        expect(image).to_be_visible(timeout=65000)
        assert image.evaluate("i=>i.complete && i.naturalWidth>1")
        data=base64.b64decode(image.get_attribute("src").split(",",1)[1],validate=True)
        (s.work/(name+".png")).write_bytes(data)
        with Image.open(io.BytesIO(data)) as pic:
            assert pic.format=="PNG"
            rgb=pic.convert("RGB")
            palette=rgb.copy()
            palette.thumbnail((96,96))
            colors=palette.getcolors(10000)
            diversity=len(colors or [])
            assert diversity>=8,(name,diversity,rgb.getbbox())
            accents=sum(n for n,(r,g,b) in colors if (g>110 and r<90 and b<170) or (r>205 and 50<g<140 and b<105))
            if must_include_asset:
                assert accents>=3,(name,accents,diversity)
            s.check("actual PNG "+name,width=rgb.width,height=rgb.height,distinct_downsampled_colors=diversity,synthetic_asset_color_pixels=accents,sha256=hashlib.sha256(data).hexdigest())
        assert filelist()==pre and plans()==existing, "Preview modified project or plans"
        return data
    def generate(n):
        before=s.events.count("batch")
        click("一键批量生成")
        expect(page.locator(".sc-summary")).to_contain_text(re.compile(rf"生成完成：(成功 {n} 项，失败 0 项|{n} 件已排入同一页)"),timeout=65000)
        assert s.events.count("batch")==before+1
    click("项目"); click("新建 / 打开项目")
    if btn("选择文件夹创建 / 打开项目").is_visible(): click("选择文件夹创建 / 打开项目")
    page.wait_for_function(f"!!{state}.rootPath")
    assert Path(page.evaluate(state+".rootPath"))==s.project
    click("工作室")
    if btn("普通画稿").count(): click("普通画稿")
    dims_ok((1440,900),True)
    dims_ok((960,720),False)
    dims_ok((760,640),False)
    dims_ok((600,680),False)
    page.set_viewport_size({"width":1440,"height":900})
    expect(field("输出格式")).to_have_value("cdr")
    expect(field("CDR 模板")).to_be_visible()
    expect(field("缩放到A3以内")).to_be_visible()
    field("输出格式").select_option("psd")
    expect(field("宽度mm")).to_be_visible()
    field("PSD 分辨率").fill("144")
    expect(field("PSD 分辨率")).to_have_value("144")
    s.check("CDR and PSD inspector reachable without launching either program")
    # Switch the first item, do not create/leave an enabled CDR initial item.
    field("输出格式").select_option("tracedraw")
    click("图文海报")
    field("输出文件名").fill("春季海报")
    # No output nor material plan just by entering metadata.
    assert not plans() and not list(s.project.rglob("*.tdraw"))
    click("公共档案模板")
    click("添加素材"); click("保存"); click("关闭快捷档案")
    field("主图 素材选择").last.select_option(index=1)
    field("副标题").last.fill("城市与自然-A")
    expect(paper()).to_contain_text("城市与自然-A")
    page.get_by_role("button",name="编辑主图",exact=True).click()
    expect(field("主图 素材选择").last).to_be_focused()
    expect(paper().get_by_alt_text("主图",exact=True)).to_be_visible()
    page.wait_for_function("Array.from(document.querySelectorAll('img[alt=主图]')).some(i => i.complete && i.naturalWidth>0)")
    s.check("inline layout follows inspector edits and focuses the linked image selector")
    page.locator("summary").filter(has_text="输出设置").click()
    field("后台保存到项目（.tdraw）").check()
    snap=plans()
    s.fail_next="proof"
    click("实际预览")
    expect(page.get_by_role("alert").filter(has_text="synthetic acceptance error").first).to_be_visible(timeout=15000)
    assert plans()==snap and not list(s.project.rglob("*.tdraw"))
    s.check("failed proof is visible and non-destructive")
    render("single-proof",True)
    for width,height in [(1440,900),(760,640)]:
        page.set_viewport_size({"width":width,"height":height})
        expect(page.get_by_alt_text("TraceDraw 实际预览")).to_be_visible()
        page.wait_for_timeout(120)
        geometry=fitted()
        s.check(f"full real page fits {width}px viewport at 100%",geometry["visible"],geometry=geometry)
        page.locator(".sc-inspector-body").evaluate("el=>el.scrollTop=0")
        screenshot(f"selected-real-{width}.png")
    page.set_viewport_size({"width":1440,"height":900})
    normal=fitted()
    click("缩小预览")
    smaller=fitted()
    assert smaller["visible"] and smaller["h"]<normal["h"]*.9
    click("适应画布")
    click("放大预览")
    assert fitted()["h"]>normal["h"]*1.08
    click("适应画布")
    assert fitted()["visible"]
    s.check("real preview zoom out/in and fit reset")
    field("副标题").last.fill("城市与自然-B")
    expect(page.get_by_alt_text("TraceDraw 实际预览")).to_have_count(0)
    expect(paper()).to_contain_text("城市与自然-B")
    generate(1)
    parent=next(s.project.rglob("春季海报.tdraw"))
    mother_hash=hashlib.sha256(parent.read_bytes()).hexdigest()
    assert "春季海报" in plans()
    s.check("single .tdraw created and project material plan updated only on generation")
    click("公共档案模板")
    # One cancelled picker, followed by real inspected synthetic master.
    click("添加 CDR / TraceDraw 模板")
    page.evaluate("p=>window.studioTemplate=p",str(parent))
    click("添加 CDR / TraceDraw 模板")
    click("保存"); click("关闭快捷档案")
    click("档案母版")
    before=s.events.count("batch")
    click("一键批量生成")
    expect(page.get_by_text("请选择公共档案中的 TraceDraw 母版",exact=False).first).to_be_visible()
    assert s.events.count("batch")==before and plans()==["春季海报"]
    s.check("invalid archive selection blocks dispatch and preserves plan")
    field("TraceDraw 母版").select_option(index=1)
    assert "TPL_POSTER_" in field("TraceDraw 母版").inner_text()
    field("输出文件名").fill("新物料")
    page.locator("summary").filter(has_text="粘贴清单导入").click()
    field("粘贴物料清单").fill("夏季海报,420x297,夏季艺术展\n秋季海报,420x297,秋季摄影展")
    click("导入清单")
    assert plans()==["春季海报"]
    for i,name in [(2,"秋季海报"),(1,"夏季海报")]:
        pick=btn(f"选择物料 {i}：{name}")
        pick.click()
        expect(pick).to_have_attribute("aria-pressed","true")
        expect(field("输出文件名")).to_have_value(name)
    s.check("left selection switches the inspected row without modifying siblings")
    field("合并为单页拼版").uncheck()  # project mode still allows one document per material
    generate(2)
    for f in ("夏季海报.tdraw","秋季海报.tdraw"): assert any(s.project.rglob(f))
    names=["春季海报","夏季海报","秋季海报"]
    assert set(plans())==set(names)
    field("合并为单页拼版").check()
    if btn("版式预览").count(): click("版式预览")
    field("列数").fill("2")
    expect(paper().locator(".sc-paper")).to_have_count(2)
    render("grid-proof",True)
    generate(2)
    assert len(list(s.project.rglob("*拼版.tdraw")))==1
    assert set(plans())==set(names) and len(plans())==3
    assert hashlib.sha256(parent.read_bytes()).hexdigest()==mother_hash
    s.check("archive master scan, imported rows, independent output, grid and plan deduplication",plans=plans())
    screenshot("studio-grid.png")
    for tab in ["浏览","项目库","项目","工作室"]: click(tab)
    assert set(plans())==set(names)
    page.reload(wait_until="domcontentloaded",timeout=45000)
    click("项目")
    if page.locator(".fl-project-card").count():page.locator(".fl-project-card").first.click()
    if not page.evaluate(state+".rootPath"):
        click("新建 / 打开项目")
        if btn("选择文件夹创建 / 打开项目").is_visible():click("选择文件夹创建 / 打开项目")
    page.wait_for_function(f"{state}.intelligence?.plannedMaterials?.length===3",timeout=8000)
    assert set(plans())==set(names)
    click("工作室")
    if btn("普通画稿").count(): click("普通画稿")
    field("输出格式").select_option("tracedraw")
    click("档案母版")
    expect(field("TraceDraw 母版")).to_contain_text("TPL_POSTER_")
    s.check("reload: project plan and archived mother survive",plans=plans())
    assert not errors,errors
    s.check("no uncaught page errors")

def main():
    args=argparser().parse_args()
    exe=args.bridge_exe.resolve(strict=True)
    work=Path(tempfile.mkdtemp(prefix="FileLane-studio-proof-")).resolve()
    print("Evidence:",work,flush=True)
    s=Session(work,exe)
    proc,log,url=startup(work)
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(headless=True, executable_path=str(args.chromium.resolve()) if args.chromium else None)
            try:
                page=browser.new_page(viewport={"width":1440,"height":900},accept_downloads=False)
                try:
                    run(page,s,url)
                    native=subprocess.run([str(exe),"batch_generate_creates_dirs_and_unique_psd_files_offline","--nocapture"],capture_output=True,creationflags=FLAGS,timeout=25)
                    native_text=native.stdout.decode(errors="replace")
                    assert native.returncode==0 and "1 passed" in native_text,native_text
                    s.check("real native PSD output and duplicate-name protection (separate backend test)")
                except Exception as e:
                    failure=f"{type(e).__name__}: {e}"
                    print("UI",page.locator("body").inner_text()[-1000:],flush=True)
                    page.screenshot(path=work/"failed.png",timeout=6000)
                    s.report(failure)
                    raise
                s.report()
            finally:
                browser.close()
    finally:
        proc.terminate()
        proc.wait(timeout=12)
        log.close()

if __name__=="__main__":
    main()







