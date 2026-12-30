"""Real single-page desk-card roster acceptance. No desktop or TraceDraw window.
Uses only a fresh OS temp directory, synthetic fixture artwork and background TraceDraw.
Usage: python scripts/test-tracedraw-deskcard-roster.py --help
"""
from __future__ import annotations

import base64
import gzip
import hashlib
import importlib.util
import io
import itertools
import json
import math
import shutil
import tempfile
from pathlib import Path

from PIL import Image
from playwright.sync_api import expect, sync_playwright

spec = importlib.util.spec_from_file_location("studio_visual", Path(__file__).with_name("test-tracedraw-studio-visual.py"))
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
MOTHER = base.ROOT / "scripts/fixtures/studio/triangle-desk-card-A4.tdraw"
SHA256 = "4f4c52db0083d98ff42ec9d24f389174219b0d2e25e9b5be46b5f79086f0a58a"
MEETING = "城市设计交流会"
HOOK = base.KERNEL_HOOK.replace(
    '() => ({path: window.studioRoot})',
    '''() => { window.fixturePickerCalls = (window.fixturePickerCalls || 0) + 1;
    return window.fixturePickerPath ? {cancelled:false,path:window.fixturePickerPath} : {cancelled:true,path:null}; }''',
)
assert HOOK != base.KERNEL_HOOK


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


class Session(base.Session):
    def __init__(self, work, bridge):
        super().__init__(work, bridge, create_project=False)
        self.output = work / "output"
        self.output.mkdir()
        self.mother = work / "三角会议桌卡_A4.tdraw"
        assert digest(MOTHER) == SHA256
        shutil.copyfile(MOTHER, self.mother)
        self.batch_requests = []

    def validate_batch(self, req):
        if req.get("standaloneOutputDir"):
            assert req["projectRoot"] == "" and not req["createDirs"]
            assert Path(req["standaloneOutputDir"]).resolve() == self.output
            assert all(not r["enabled"] or (r["outputFormat"] == "tracedraw" and r["saveToProject"] and not r["targetSubdir"]) for r in req["rows"]), "No window, outside output or project scaffold"
        else:
            super().validate_batch(req)
        self.batch_requests.append(req)


def descendants(shape):
    yield shape
    for child in (shape["kind"].get("children") or []):
        yield from descendants(child)


def verify_file(s, path, persons, request):
    data = json.loads(gzip.decompress(path.read_bytes()))
    [page] = data["pages"]
    [layer] = page["layers"]
    shapes = layer["shapes"]
    assert len(shapes) == len(persons)
    opts = request["grid"]
    ncols = min(opts["columns"], len(persons))
    nrows = math.ceil(len(persons) / ncols)
    assert ncols > 1 and nrows > 1
    margin, gx, gy = (opts[k] for k in ("margin","gapX","gapY"))
    w = ncols*210 + (ncols-1)*gx + 2*margin
    h = nrows*297 + (nrows-1)*gy + 2*margin
    assert page["size"] == {"width":w, "height":h}
    ids = set()
    rectangles = []
    logo_blobs = set()
    for i, (group, (name, company)) in enumerate(zip(shapes, persons)):
        spots = list(descendants(group))
        for item in spots:
            assert item["id"] not in ids
            ids.add(item["id"])
        assert group["kind"]["type"] == "group"
        for label, value in (("$人物姓名",name),("$人物公司",company),("$会议名称",MEETING)):
            found = [sh["kind"] for sh in spots if sh["name"] == label]
            assert len(found)==2
            assert ["".join(sp["text"] for sp in t["spans"]) for t in found] == [value,value], (i,label)
        logos = [sh["kind"] for sh in spots if sh["name"] == "@image:Logo"]
        assert len(logos) == 2
        for logo in logos:
            key = logo["png"]
            assert logo["type"] == "bitmap" and key.startswith("blob:")
            if key not in logo_blobs:
                blob = data["blobs"][int(key[5:])]
                with Image.open(io.BytesIO(base64.b64decode(blob,validate=True))) as image:
                    assert image.size == (640,420)
                    assert image.convert("RGB").getpixel((3,3)) == (18,166,121)
                    assert image.convert("RGB").getpixel((275,90)) == (240,92,51)
                logo_blobs.add(key)
        [frame] = [sh for sh in spots if sh["name"]=="LF_BATCH_FRAME"]
        assert frame["transform"]==[1,0,0,1,0,0] and frame["kind"]["rect"]=={"x0":0,"x1":210,"y0":0,"y1":297}
        a,b,c,d,x,y = group["transform"]
        assert (a,b,c,d) == (1,0,0,1)
        assert (x,y) == (margin + i%ncols*(210+gx),margin+(nrows-1-i//ncols)*(297+gy))
        assert 0<=x<=x+210<=w and 0<=y<=y+297<=h
        rectangles.append((x,y,x+210,y+297))
    assert len(logo_blobs)==1, "one shared logo must not be re-embedded per copy"
    assert all(x2<=x3 or x4<=x1 or y2<=y3 or y4<=y1 for (x1,y1,x2,y2),(x3,y3,x4,y4) in itertools.combinations(rectangles,2))
    s.check("one physical page; all editable card frames fit without overlap; every substitution verified on both faces",
            people=len(persons), size_mm=[w,h], grid=[ncols,nrows], name_texts=len(persons)*2, company_texts=len(persons)*2,
            shared_meeting_texts=len(persons)*2, shared_logo_images=len(persons)*2, unique_shape_ids=len(ids), bytes=path.stat().st_size)
    return w,h


def roster(count):
    surnames = list("方周林柳白苏吕叶许陆")
    firstnames = ["知远","星禾","清和","知夏","初阳","嘉言","子书"]
    return [(surnames[i%10]+firstnames[i//10], f"示例单位{i+1:02d}") for i in range(count)]


def run(page,s,url,n):
    errors = base.install_page(page,s,url,HOOK)
    btn=lambda name: page.get_by_role("button",name=name,exact=True)
    click=lambda name: btn(name).first.click()
    field=lambda name: page.get_by_label(name,exact=True)
    state="window.studioTestKernel.state.getState()"
    def untouched():
        assert not s.project.exists()
        assert not page.evaluate(f"!!{state}.rootPath")
        assert not page.evaluate(f"{state}.intelligence?.plannedMaterials?.length || 0")
        assert digest(MOTHER) == digest(s.mother) == SHA256
    actual_options=lambda path:page.evaluate("p=>window.fixturePickerPath=p",str(path) if path else None)
    page.set_default_timeout(9000)
    click("工作室")
    if btn("普通画稿").count(): click("普通画稿")
    untouched()
    click("公共档案模板")
    page.evaluate("p=>window.studioTemplate=p",str(s.mother))
    click("添加 CDR / TraceDraw 模板"); click("保存"); click("添加素材"); click("保存"); click("关闭快捷档案")
    field("选择自定义模板").select_option(index=1)
    expect(field("TraceDraw 母版")).to_contain_text("TPL_三角桌卡_A4")
    field("会议名称").last.fill(MEETING)
    field("Logo 素材选择").last.select_option(index=1)
    imported = page.locator("ol.sc-items > li")
    assert imported.count()==1
    page.locator("summary").filter(has_text="粘贴清单导入").click()
    paste=field("粘贴物料清单")
    paste.fill("   "); expect(btn("导入清单")).to_be_disabled()
    paste.fill("姓名\t未知列\n周知远\t二区")
    expect(btn("导入清单")).to_be_disabled()
    expect(page.get_by_label("导入预览")).to_contain_text("未知列")
    assert imported.count()==1 and s.events.count("batch")==0
    s.check("empty and unknown-header inputs create no batch, no phantom rows")
    people=roster(n)
    paste.fill("姓名\t公司\r\n"+"\r\n".join(x+"\t"+y for x,y in people)+"\r\n\r\n")
    click("导入清单"); expect(imported).to_have_count(n)
    expect(field("合并为单页拼版")).to_be_checked()
    for i in (0,n//2,n-1):
        imported.nth(i).get_by_role("button").click()
        expect(field("人物姓名").last).to_have_value(people[i][0])
        expect(field("人物公司").last).to_have_value(people[i][1])
        expect(field("会议名称").last).to_have_value(MEETING)
        assert field("Logo 素材选择").last.input_value()
    untouched()
    s.check("Excel TSV pasted and mapped to custom slots; inspector samples and default single page",rows=n)
    # Cancel choosing an export destination. Whether initiated from Generate or Choose Folder, no write.
    actual_options(None)
    click("选择输出文件夹")
    assert page.evaluate("window.fixturePickerCalls")>=1
    click("一键批量生成")
    assert not list(s.output.iterdir()) and not s.batch_requests
    untouched()
    s.check("cancel directory selection and generate without a destination: no write, no forced project")
    actual_options(s.output); click("选择输出文件夹")
    if btn("版式预览").count(): click("版式预览")
    click("实际预览")
    proof=page.get_by_alt_text("TraceDraw 实际预览",exact=True)
    expect(proof).to_be_visible(timeout=80000)
    proofbytes=base64.b64decode(proof.get_attribute("src").split(",",1)[1],validate=True)
    (s.work/"roster-proof.png").write_bytes(proofbytes)
    im=Image.open(io.BytesIO(proofbytes)).convert("RGB")
    palette=im.copy(); palette.thumbnail((600,600))
    assert len(palette.getcolors(400000) or [])>30
    assert any(r>190 and 60<g<135 and b<110 for c,(r,g,b) in palette.getcolors(400000))
    untouched()
    assert not list(s.output.iterdir())
    s.check("headless TraceDraw actually rendered full roster, without creating any output or project",pixels=list(im.size))
    for _ in range(8):
        toast=btn("关闭通知").first
        if not toast.is_visible(): break
        toast.click()
    mask=page.locator('[title*="FileLane-studio-proof-"], .sc-output-path')
    page.screenshot(path=s.work/"roster-studio.png",mask=[mask], mask_color="#555b68")
    def generate():
        before=set(s.output.glob("*.tdraw"))
        num=len(s.batch_requests)
        click("一键批量生成")
        page.wait_for_function("() => !document.querySelector('.fl-sc-footer .primary')?.disabled",timeout=80000)
        expect(page.locator(".sc-summary")).to_contain_text(f"{n} 件已排入同一页",timeout=80000)
        assert len(s.batch_requests)==num+1
        after=set(s.output.glob("*.tdraw"))
        assert len(after-before)==1
        return (after-before).pop()
    first=generate()
    assert list(s.output.iterdir())==[first]
    w,h = verify_file(s,first,people,s.batch_requests[-1])
    assert abs(im.width/im.height - w/h) < .004
    firsthash=digest(first)
    second=generate()
    assert second!=first and digest(first)==firsthash
    assert set(s.output.iterdir())=={first,second}
    untouched()
    s.check("repeat generates exactly one new file without overwriting first; master bytes unchanged; zero project files or plans",master_sha256=digest(MOTHER))
    assert not errors,errors
    s.check("no uncaught browser errors")
    return first


def custom_run(page,s,url):
    doc=json.loads(gzip.decompress(s.mother.read_bytes()))
    group=doc["pages"][0]["layers"][0]["shapes"][0]
    names={"TPL_三角桌卡_A4":"TPL_动态测试","$人物姓名":"$奖项","$人物公司":"@text:颁奖单位","$会议名称":"$活动主题","@image:Logo":"@image:照片"}
    for shape in descendants(group):
        if shape["name"] in names: shape["name"]=names[shape["name"]]
    doc["title"]="自定义奖项母版"
    master=s.work/"自定义奖项母版.tdraw"
    master.write_bytes(gzip.compress(json.dumps(doc,ensure_ascii=False).encode("utf8"),mtime=0))
    masterhash=digest(master)
    errors=base.install_page(page,s,url,HOOK)
    btn=lambda x:page.get_by_role("button",name=x,exact=True).first
    field=lambda x:page.get_by_label(x,exact=True)
    click=lambda x:btn(x).click()
    click("工作室")
    if btn("普通画稿").count(): click("普通画稿")
    assert not s.project.exists() and not page.evaluate("window.studioTestKernel.state.getState().rootPath")
    click("公共档案模板")
    page.evaluate("p=>window.studioTemplate=p",str(master)); click("添加 CDR / TraceDraw 模板"); click("保存")
    click("添加素材"); click("保存"); click("关闭快捷档案")
    dropdown=field("选择自定义模板")
    key=dropdown.locator("option").filter(has_text="TPL_动态测试").get_attribute("value")
    dropdown.select_option(key)
    table=page.get_by_role("table",name="模板变量表",exact=True)
    expect(table).to_be_visible()
    headers=table.get_by_role("columnheader")
    for k in ("活动主题","奖项","颁奖单位","照片"):
        expect(headers.filter(has_text=k)).to_have_count(1)
    for k in ("人物公司","人物姓名","会议名称","Logo"):
        expect(headers.filter(has_text=k)).to_have_count(0)
    s.check("second custom template yields four unique variable columns, no desk-card columns")
    page.locator("summary").filter(has_text="粘贴清单导入").click()
    field("粘贴物料清单").fill("场次主题\t获奖类别\t发证机构\n城市之光\t年度设计奖\t示例设计院\n星芒计划\t创新奖\t示例评委会")
    field("指定首行为表头").check()
    expect(btn("导入清单")).to_be_disabled()
    for index,(heading,key) in enumerate([("场次主题","活动主题"),("获奖类别","奖项"),("发证机构","颁奖单位")],1):
        field(f"映射第 {index} 列：{heading}").select_option(value=key)
    expect(btn("导入清单")).to_be_enabled()
    mapping=page.locator(".sc-mapping")
    if not mapping.get_attribute("open")=="":
        mapping.locator("summary").click()
    panel=page.locator(".sc-list-import")
    panel.screenshot(path=s.work/"arbitrary-mapping.png")
    s.check("three unrelated Excel header names explicitly assigned in UI; cannot import until all three are resolved")
    click("导入清单")
    expect(table.locator("tbody tr")).to_have_count(2)
    expect(table.get_by_label("第 1 行 奖项",exact=True)).to_have_value("年度设计奖")
    table.get_by_label("第 2 行 奖项",exact=True).fill("手动修订奖")
    table.get_by_label("第 2 行 颁奖单位",exact=True).fill("创新设计中心")
    for i in (1,2): table.get_by_label(f"第 {i} 行 照片 素材选择",exact=True).select_option(index=1)
    expect(table.get_by_label("第 1 行 奖项",exact=True)).to_have_value("年度设计奖")
    page.screenshot(path=s.work/"arbitrary-variable-table.png",mask=[page.locator('[title*="FileLane-studio-proof-"]')],mask_color="#555b68")
    page.evaluate("p=>window.fixturePickerPath=p",str(s.output)); click("选择输出文件夹")
    click("版式预览"); click("实际预览")
    proof=page.get_by_alt_text("TraceDraw 实际预览",exact=True); expect(proof).to_be_visible(timeout=80000)
    (s.work/"arbitrary-proof.png").write_bytes(base64.b64decode(proof.get_attribute("src").split(",")[1],validate=True))
    assert not list(s.output.iterdir())
    click("一键批量生成"); expect(page.locator(".sc-summary")).to_contain_text("2 件已排入同一页",timeout=80000)
    [out]=s.output.iterdir()
    actual=json.loads(gzip.decompress(out.read_bytes())); [sheet]=actual["pages"]; g=sheet["layers"][0]["shapes"]; assert len(g)==2
    for card, vals in zip(g,[("城市之光","年度设计奖","示例设计院"),("星芒计划","手动修订奖","创新设计中心")]):
        spots=list(descendants(card))
        for k,val in zip(["$活动主题","$奖项","@text:颁奖单位"],vals):
            assert ["".join(z["text"] for z in t["kind"]["spans"]) for t in spots if t["name"]==k]==[val,val],(k,val)
        photos=[p["kind"] for p in spots if p["name"]=="@image:照片"]
        assert len(photos)==2
        for photo in photos:
            idx=int(photo["png"].split(":")[1])
            image=Image.open(io.BytesIO(base64.b64decode(actual["blobs"][idx],validate=True))).convert("RGB")
            assert image.size==(640,420) and image.getpixel((3,3))==(18,166,121)
    assert len(s.batch_requests)==1 and not s.project.exists() and digest(master)==masterhash and digest(MOTHER)==SHA256
    assert not page.evaluate("window.studioTestKernel.state.getState().intelligence?.plannedMaterials?.length || 0")
    assert not errors,errors
    s.check("arbitrary award/company/photo table edits persisted twice per row; untouched row and template, one actual file and one page, no project",rows=2)


def main():
    p=base.argparser(); p.description=__doc__
    p.add_argument("--count",type=int,choices=range(10,65),default=30,metavar="10..64")
    p.add_argument("--case",choices=["deskcard","custom"],default="deskcard")
    args=p.parse_args(); exe=args.bridge_exe.resolve(strict=True)
    work=Path(tempfile.mkdtemp(prefix="FileLane-studio-proof-roster-")).resolve()
    print("Isolated evidence:",work,flush=True)
    s=Session(work,exe)
    proc,log,url=base.startup(work)
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(headless=True,executable_path=str(args.chromium.resolve()) if args.chromium else None)
            try:
                page=browser.new_page(viewport={"width":1440,"height":900},accept_downloads=False)
                try:
                    if args.case=="deskcard": run(page,s,url,args.count)
                    else: custom_run(page,s,url)
                except Exception as exc:
                    s.report(str(exc)); print(page.locator("body").inner_text()[-2200:],flush=True)
                    page.screenshot(path=work/"failed.png",timeout=7000)
                    raise
                s.report()
            finally:
                browser.close()
    finally:
        proc.terminate(); proc.wait(timeout=15); log.close()

if __name__=="__main__":
    main()
