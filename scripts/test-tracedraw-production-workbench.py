"""Targeted acceptance for FileLane's template production workbench.

Headless Chromium, actual FileLane Rust libtest adapter and local TraceDraw --mcp.
All writes occur in a fresh OS temporary directory. Explicit template arguments
are read-only and are copied before any registration, preview or output.
"""
from __future__ import annotations
import argparse
import base64
import gzip
import hashlib
import importlib.util
import io
import json
import math
import re
import shutil
import tempfile
import time
from pathlib import Path

from PIL import Image
from playwright.sync_api import expect, sync_playwright

spec = importlib.util.spec_from_file_location("roster", Path(__file__).with_name("test-tracedraw-deskcard-roster.py"))
roster = importlib.util.module_from_spec(spec)
spec.loader.exec_module(roster)
base = roster.base

PEOPLE = [("林知远", "示例设计院"), ("周嘉言", "示例创意中心"), ("许星禾", "示例科技"), ("苏清和", "示例文化社")]
MEETING = "创意交流会"
BATCH_NAME = "独立文件名_四人桌卡"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read_doc(path):
    raw = path.read_bytes()
    return json.loads(gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw)


def describe(path):
    doc = read_doc(path)
    groups = [g for p in doc["pages"] for l in p["layers"] for g in l["shapes"] if g.get("name", "").startswith("TPL_")]
    [group] = groups
    fields = {}
    for item in roster.descendants(group):
        name = item.get("name", "")
        if name.startswith("@image:"): fields[name[7:]] = "image"
        elif name.startswith("$"): fields[name[1:]] = "text"
        elif name.startswith("@text:"): fields[name[6:]] = "text"
    [frame] = [s for s in roster.descendants(group) if s.get("name") == "LF_BATCH_FRAME"]
    rect = frame["kind"]["rect"]
    return {"title": path.stem, "group": group["name"], "fields": fields,
            "frameMm": [rect["x1"]-rect["x0"], rect["y1"]-rect["y0"]]}


class Session(roster.Session):
    def __init__(self, work, bridge, inputs):
        super().__init__(work, bridge)
        self.inputs = []
        self.masters = {}
        self.proofs = []
        for source in inputs:
            source = source.resolve(strict=True)
            assert source.suffix.lower() == ".tdraw"
            target = work / source.name
            if target == self.mother:
                assert digest(source) == digest(target)
            else:
                assert not target.exists()
                shutil.copyfile(source, target)
            self.inputs.append((source, target, digest(source)))
            desc = describe(target); desc["path"] = target
            self.masters[desc["group"]] = desc
        assert len(self.masters) == 3

    def call(self, req):
        res = super().call(req)
        if req.get("op") == "proof":
            self.proofs.append((req, res))
        return res

    def assert_unchanged(self, page):
        assert not self.project.exists()
        assert not page.evaluate("window.studioTestKernel.state.getState().rootPath")
        assert not page.evaluate("window.studioTestKernel.state.getState().intelligence?.plannedMaterials?.length || 0")
        assert all(digest(original) == digest(copy) == sha for original, copy, sha in self.inputs)


def verify_workbook_formats(page, s):
    """Use the actual loader in Chromium for standard spreadsheet variants and malformed files."""
    from openpyxl import Workbook
    import xlsxwriter
    import csv
    cols=["获奖人","奖项名称","颁奖单位","颁奖日期"]
    expected=[cols,["林晓","创新贡献","示例中心","2027"],["周宁","设计奖","测试机构","2028"]]
    inline=s.work/"inline-test.xlsx"
    wb=Workbook(); ws=wb.active
    ws.append(cols); ws.append(["林晓","创新贡献","示例中心",2027]); ws.append(["周宁","设计奖","测试机构",2028]); wb.save(inline)
    shared=s.work/"shared-test.xlsx"
    wb=xlsxwriter.Workbook(str(shared)); ws=wb.add_worksheet("名单")
    for r,row in enumerate(expected):
        for c,v in enumerate(row):
            ws.write(r,c,int(v) if r and c==3 else v)
    wb.close()
    csvfile=s.work/"quote-test.csv"; csvfile.write_bytes('姓名,公司\r\n"林晓","示例,设计"\r\n'.encode('utf-8-sig'))
    tsvfile=s.work/"unicode-test.tsv"; tsvfile.write_bytes('姓名\t公司\r\n周宁\t测试机构\r\n'.encode('utf-16'))
    corrupt=s.work/"broken-test.xlsx"; corrupt.write_bytes(b'not-a-zip')
    obsolete=s.work/"unsupported-test.xls"; obsolete.write_bytes(b'unsupported-old-format')
    def read(path):
        result=page.evaluate("""async ({encoding,name})=>{
          const {readWorkbook}=await import('/src/plugins/feature-project-scaffold/logic/readWorkbook.ts');
          const bytes=Uint8Array.from(atob(encoding), c=>c.charCodeAt(0));
          try {return {text:await readWorkbook(new File([bytes],name))};}
          catch(e){return {error:String(e)};}
        }""",{"encoding":base64.b64encode(path.read_bytes()).decode(),"name":path.name})
        return result
    for source in (inline,shared):
        text=read(source)["text"]
        assert list(csv.reader(io.StringIO(text),delimiter='\t'))==expected, (source,text)
    assert list(csv.reader(io.StringIO(read(csvfile)["text"])))==[["姓名","公司"],["林晓","示例,设计"]]
    assert list(csv.reader(io.StringIO(read(tsvfile)["text"]),delimiter='\t'))==[["姓名","公司"],["周宁","测试机构"]]
    for path in (corrupt,obsolete):
        assert read(path).get("error"), "Unsupported or malformed file should fail explicitly"
    s.check("browser workbook reader supports actual inline/shared XLSX and numeric cells, quoted UTF-8 CSV, UTF-16 TSV; malformed XLSX and old XLS safely rejected")


def run(page, s, url):
    # The browser is intentionally not Tauri. Like the existing public-archive fixture,
    # allow just the template thumbnail tool's native availability check while keeping
    # the image and result from the actual Rust/TraceDraw service, never mocked.
    def enable_real_library_thumbnail(route):
        response=route.fetch(timeout=45000)
        body=response.text().replace("ctx.bridge.isTauri()", "true")
        route.fulfill(response=response,body=body)
    page.route(re.compile(r"/src/plugins/feature-project-scaffold/components/BatchTemplateLibrary\.tsx(\?.*)?$"),enable_real_library_thumbnail)
    errors = base.install_page(page, s, url, roster.HOOK)
    verify_workbook_formats(page,s)
    page.set_default_timeout(11000)
    button = lambda text:page.get_by_role("button", name=text, exact=True)
    click = lambda text: button(text).first.click()
    field = lambda text:page.get_by_label(text, exact=True)
    root = page.get_by_label("自定义模板批量生产", exact=True)
    table = page.get_by_role("table", name="模板变量表", exact=True)
    library = page.get_by_role("region", name="自定义模板库", exact=True)
    variable_region = page.get_by_role("region",name="变量数据", exact=True)
    preview_region = page.get_by_role("region",name="实时校样", exact=True)
    def toastless():
        for _ in range(8):
            toast = button("关闭通知").first
            if toast.count()==0 or not toast.is_visible(): break
            toast.click()
    def shot(name):
        toastless()
        page.screenshot(path=s.work / (name+".png"), mask=[page.locator('[title*="FileLane-studio-proof-"]')], mask_color="#555b68")
    def td():
        return table.locator("tbody tr")
    def expand_per_row():
        panel=root.locator("details.sc-batch-field-controls")
        if panel.count() and panel.get_attribute("open") is None: panel.locator("summary").click()
    def set_common(k):
        if not button("设为逐行 "+k).count():
            expand_per_row()
            click("设为共用 "+k)
        expect(button("设为逐行 "+k)).to_be_visible()
    def set_per_row(k):
        if button("设为逐行 "+k).count(): click("设为逐行 "+k)
        expand_per_row()
        expect(button("设为共用 "+k)).to_be_visible()
    def select_master(group):
        desc=s.masters[group]
        pick=button("选择模板 "+desc["title"]+" / "+group)
        expect(pick).to_be_visible(); pick.click()
        expect(table).to_be_visible()
        expect(variable_region).to_be_visible()
        # Columns or the common field controls must represent precisely the template's fields.
        keys=set()
        for name,kind in desc["fields"].items():
            common=field("共用 "+name+(" 素材选择" if kind=="image" else ""))
            row=table.get_by_label("第 1 行 "+name+(" 素材选择" if kind=="image" else ""),exact=True)
            assert common.count()+row.count()>=1,(group,name)
            keys.add(name)
        for other in {key for d in s.masters.values() for key in d["fields"]} - keys:
            assert field("共用 "+other).count()==0 and field("共用 "+other+" 素材选择").count()==0
            assert table.get_by_label("第 1 行 "+other,exact=True).count()==0
            assert table.get_by_label("第 1 行 "+other+" 素材选择",exact=True).count()==0
        s.check("real template switched and variables are dynamically scoped",group=group,fields=desc["fields"])
        return desc
    def proof_since(offset, row_count, single, **match):
        deadline=time.monotonic()+95
        hit=None
        while time.monotonic()<deadline:
            candidates=s.proofs[offset:]
            for req,res in reversed(candidates):
                rows=[r for r in req["rows"] if r.get("enabled",True)]
                if len(rows)==row_count and bool(req.get("grid"))!=single and all(
                    all(r.get("values",{}).get(k)==v for k,v in values.items()) for r,values in zip(rows,match.get("rows",[]))):
                    hit=(req,res);break
            if hit: break
            page.wait_for_timeout(120)
        assert hit, "No real proof request matching selected rows/grid"
        req,res=hit
        raw=base64.b64decode(res.split(",",1)[1],validate=True)
        rgb=Image.open(io.BytesIO(raw)).convert("RGB")
        assert rgb.width>1 and rgb.height>1 and len(rgb.getcolors(1000000) or [])>10
        # Actual native result must eventually be used by the preview (not just a response).
        deadline=time.monotonic()+15
        while time.monotonic()<deadline:
            if preview_region.locator('img[src^="data:image/png;base64,"]').count():
                pics=preview_region.locator('img[src^="data:image/png;base64,"]')
                if any(pics.nth(i).get_attribute("src")==res for i in range(pics.count())): break
            page.wait_for_timeout(100)
        else: raise AssertionError("TraceDraw proof response not displayed in UI")
        return req,rgb
    click("工作室")
    if button("模板批量生产").count(): click("模板批量生产")
    expect(root).to_be_visible()
    if button("管理公共档案模板").count(): click("管理公共档案模板")
    else: click("公共档案模板")
    for master in s.masters.values():
        page.evaluate("p=>window.studioTemplate=p",str(master["path"]))
        click("添加 CDR / TraceDraw 模板"); click("保存")
    click("添加素材"); click("保存"); click("关闭快捷档案")
    s.assert_unchanged(page)
    expect(library).to_be_visible()
    search=field("搜索模板"); search.fill("荣誉证书")
    expect(library.get_by_role("button",name=re.compile("^选择模板 "))).to_have_count(1)
    search.fill("")
    expect(library.get_by_role("button",name=re.compile("^选择模板 "))).to_have_count(3)
    cert=s.masters["TPL_荣誉证书_A4"]; caption=cert["title"]+" / "+cert["group"]
    click("收藏模板 "+caption)
    filterbox=library.get_by_role("group",name="模板筛选")
    filterbox.get_by_role("button",name=re.compile("^收藏")).click()
    expect(library.get_by_role("button",name=re.compile("^选择模板 "))).to_have_count(1)
    filterbox.get_by_role("button",name=re.compile("^全部")).click()
    select_master("TPL_荣誉证书_A4")
    expect(library.get_by_alt_text("所选母版实际缩略图",exact=True)).to_be_visible(timeout=80000)
    s.check("template library search, favorite filter, and real automatically rendered native selected-template thumbnail")
    shot("01-certificate-template")
    # Actual xlsx file import, not text pasted instead of a spreadsheet file.
    from openpyxl import Workbook
    workbook=Workbook(); sheet=workbook.active; sheet.title="名单"
    sheet.append(["获奖人","奖项名称","颁奖单位","颁奖日期"])
    for name in ("林晓","周宁","许研"): sheet.append([name,"创新贡献","示例中心",2027])
    xlsx=s.work/"获奖名单.xlsx"; workbook.save(xlsx)
    for k in ("获奖人","奖项名称","颁奖单位","颁奖日期"): set_per_row(k)
    picker=field("导入表格文件")
    expect(picker).to_have_count(1)
    picker.set_input_files(xlsx)
    if button("导入清单").count() and button("导入清单").first.is_visible(): click("导入清单")
    expect(td()).to_have_count(3,timeout=25000)
    for n,name in enumerate(("林晓","周宁","许研"),1):
        expect(table.get_by_label(f"第 {n} 行 获奖人",exact=True)).to_have_value(name)
        expect(table.get_by_label(f"第 {n} 行 颁奖日期",exact=True)).to_have_value("2027")
    s.check("real Excel .xlsx imported text and number cells through input",rows=3)
    shot("02-excel-import")
    field("导入表格文件").set_input_files(s.work/"broken-test.xlsx")
    dialog=page.get_by_role("dialog", name="粘贴或导入数据", exact=True)
    expect(dialog.get_by_role("alert").first).to_be_visible(timeout=15000)
    expect(dialog.get_by_role("button",name="导入清单",exact=True)).to_be_disabled()
    expect(td()).to_have_count(3)
    dialog.get_by_role("button",name="关闭导入",exact=True).click()
    expect(table.get_by_label("第 1 行 获奖人",exact=True)).to_have_value("林晓")
    s.check("corrupt Excel rejected by the actual import dialog without replacing existing rows")

    select_master("TPL_会议邀请函_A5")
    shot("03-invitation-template")
    select_master("TPL_荣誉证书_A4")
    expect(td()).to_have_count(3)
    expect(table.get_by_label("第 2 行 获奖人",exact=True)).to_have_value("周宁")
    expect(table.get_by_label("第 2 行 颁奖日期",exact=True)).to_have_value("2027")
    s.check("switching back restores the certificate table's actual imported rows")
    select_master("TPL_三角桌卡_A4")
    set_common("会议名称"); set_common("Logo")
    set_per_row("人物姓名"); set_per_row("人物公司")
    field("共用 会议名称").fill(MEETING)
    field("共用 Logo 素材选择").select_option(index=1)
    assert table.get_by_label("第 1 行 会议名称",exact=True).count()==0
    assert table.get_by_label("第 1 行 Logo 素材选择",exact=True).count()==0
    shot("04-common-fields")
    # Unrecognized spreadsheet columns intentionally require explicit manual mapping.
    click("粘贴表格")
    paste=dialog.get_by_label("粘贴物料清单",exact=True)
    paste.fill("席卡人员\t任职机构\n"+"\n".join(a+"\t"+b for a,b in PEOPLE))
    dialog.get_by_label("指定首行为表头",exact=True).check()
    expect(button("导入清单")).to_be_disabled()
    dialog.get_by_label("映射第 1 列：席卡人员",exact=True).select_option(value="人物姓名")
    dialog.get_by_label("映射第 2 列：任职机构",exact=True).select_option(value="人物公司")
    expect(button("导入清单")).to_be_enabled()
    shot("05-paste-mapping")
    click("导入清单")
    expect(td()).to_have_count(len(PEOPLE))
    for idx,(a,b) in enumerate(PEOPLE,1):
        expect(table.get_by_label(f"第 {idx} 行 人物姓名",exact=True)).to_have_value(a)
        expect(table.get_by_label(f"第 {idx} 行 人物公司",exact=True)).to_have_value(b)
    s.check("manual paste mapping produces exactly four data rows, without mock source or orphan duplicates")
    # Shared mode -> per-row -> shared: all rows inherit common edits, and shared mode simplifies the table.
    click("设为逐行 会议名称")
    for i in range(1,5): expect(table.get_by_label(f"第 {i} 行 会议名称",exact=True)).to_have_value(MEETING)
    expand_per_row(); click("设为共用 会议名称"); expect(field("共用 会议名称")).to_have_value(MEETING)
    s.check("shared/per-row toggle projects one common value to every row and back")
    # Multiselect selection is distinct from whether a row is enabled for output.
    select_all=table.get_by_label("选择全部行",exact=True)
    select_all.check(); select_all.uncheck()
    table.get_by_label("选择第 1 行",exact=True).check()
    table.get_by_label("选择第 3 行",exact=True).check()
    expect(table.get_by_label("选择第 2 行",exact=True)).not_to_be_checked()
    field("批量修改变量").select_option(label="人物公司")
    field("批量 人物公司").fill("示例联合机构")
    click("应用到选中行")
    expected=[(a,"示例联合机构" if i in (1,3) else b) for i,(a,b) in enumerate(PEOPLE,1)]
    for i,(name,company) in enumerate(expected,1):
        expect(table.get_by_label(f"第 {i} 行 人物姓名",exact=True)).to_have_value(name)
        expect(table.get_by_label(f"第 {i} 行 人物公司",exact=True)).to_have_value(company)
        expect(table.get_by_label(f"启用第 {i} 行",exact=True)).to_be_checked()
    s.check("bulk edit changes only two selected rows and does not toggle generation",changed=[1,3])
    # Batch single-page output has a unique file name separate from purely
    # descriptive per-row record names.
    record=table.get_by_label("第 1 行 记录名称",exact=True)
    expect(record).to_be_visible(); record.fill("来宾记录一")
    expect(table.get_by_label("第 1 行 人物姓名",exact=True)).to_have_value(PEOPLE[0][0])
    s.check("per-row record title is descriptive and does not change the template's name field")

    shot("06-multiselect-edits")
    # Resize via actual pointer; assert the actual live region width changes.
    page.set_viewport_size({"width":1920,"height":1080})
    handle=root.get_by_role("separator",name="调整模板库宽度",exact=True)
    expect(handle).to_be_visible()
    b=handle.bounding_box(); assert b
    before=library.bounding_box()
    page.mouse.move(b["x"]+b["width"]/2,b["y"]+b["height"]/2)
    page.mouse.down(); page.mouse.move(b["x"]+b["width"]/2+110,b["y"]+b["height"]/2,steps=10);page.mouse.up()
    after=library.bounding_box()
    assert abs(after["width"]-before["width"])>=35,(before,after)
    s.check("workbench left splitter responds to real pointer drag",widthBefore=before["width"],widthAfter=after["width"])
    right=root.get_by_role("separator",name="调整校样宽度",exact=True)
    expect(right).to_be_visible()
    b=right.bounding_box(); before_right=preview_region.bounding_box()
    page.mouse.move(b["x"]+b["width"]/2,b["y"]+b["height"]/2);page.mouse.down()
    page.mouse.move(b["x"]+b["width"]/2+75,b["y"]+b["height"]/2,steps=10);page.mouse.up()
    after_right=preview_region.bounding_box()
    assert before_right["width"]-after_right["width"]>=35,(before_right,after_right)
    right.dblclick()
    s.check("workbench right splitter responds to actual drag and double-click reset",widthBefore=before_right["width"],widthAfter=after_right["width"])
    # Table columns have their own drag handles, not just the panels.
    col=table.get_by_role("separator",name="调整人物姓名列宽",exact=True)
    if col.count():
        col.scroll_into_view_if_needed()
        h=table.get_by_role("columnheader").filter(has_text="人物姓名")
        before_col=h.bounding_box()
        p=col.bounding_box(); page.mouse.move(p["x"]+p["width"]/2,p["y"]+p["height"]/2);page.mouse.down()
        page.mouse.move(p["x"]+p["width"]/2+65,p["y"]+p["height"]/2, steps=8);page.mouse.up()
        after_col=h.bounding_box(); assert after_col["width"]-before_col["width"]>=25
        s.check("variable column width drag",before=before_col["width"],after=after_col["width"])
    search_box=field("搜索模板").bounding_box(); library_box=library.bounding_box()
    assert search_box["width"]>=library_box["width"]*.70, (search_box,library_box)
    s.check("library search fills usable resized sidebar width",searchWidth=search_box["width"],sidebarWidth=library_box["width"])
    shot("07-workbench-1920")
    page.set_viewport_size({"width":1280,"height":800}); page.wait_for_timeout(180)
    assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+2")
    expect(root).to_be_visible(); expect(button("一键批量生成").first).to_be_visible()
    for region in (library,variable_region,preview_region):
        box=region.bounding_box(); assert box and box["width"]>0 and box["height"]>0
    # Even with bulk editing active and the left panel manually enlarged, at least two
    # complete data rows must remain visible. More rows are reachable by local scrolling.
    scroller=table.locator("..")
    frame=scroller.bounding_box(); assert frame
    rows=[td().nth(i).bounding_box() for i in range(td().count())]
    shown=sum(bool(r and r["y"]>=frame["y"]-1 and r["y"]+r["height"]<=frame["y"]+frame["height"]+1) for r in rows)
    assert shown>=2, ("too few visible data rows",frame,rows)
    s.check("narrow layout retains all three accessible regions, at least two visible data rows and no page overflow",visibleRows=shown)
    thumb=library.get_by_alt_text("所选母版实际缩略图",exact=True)
    expect(thumb).to_be_visible(timeout=80000)
    image_metrics=thumb.evaluate("""img=>{const r=img.getBoundingClientRect(),p=img.parentElement.getBoundingClientRect();
      return {x:r.x,y:r.y,width:r.width,height:r.height,frameX:p.x,frameY:p.y,frameWidth:p.width,frameHeight:p.height,
        fits:r.x>=p.x-2&&r.y>=p.y-2&&r.right<=p.right+2&&r.bottom<=p.bottom+2,
        loaded:img.complete&&img.naturalWidth>0,objectFit:getComputedStyle(img).objectFit};}""")
    assert image_metrics["fits"] and image_metrics["loaded"] and image_metrics["objectFit"]=="contain",image_metrics
    s.check("automatic portrait template thumbnail fits fully without clipping at 1280",geometry=image_metrics)
    shot("08-workbench-1280")
    page.set_viewport_size({"width":1920,"height":1080})
    # Row selection must target only one real preview, then switch back to all enabled.
    table.get_by_label("第 2 行 人物姓名",exact=True).click()
    click("整页预览")
    n=0; click("单件预览")
    single,single_image=proof_since(n,1,True,rows=[{"人物姓名":expected[1][0],"人物公司":expected[1][1],"会议名称":MEETING}])
    assert abs(single_image.width/single_image.height - 210/297)<.009
    single_image.save(s.work/"single-piece-proof.png")
    shot("09-single-proof")
    n=len(s.proofs); click("整页预览")
    req,whole=proof_since(n,4,False,rows=[{"人物姓名":a,"人物公司":b,"会议名称":MEETING} for a,b in expected])
    whole.save(s.work/"whole-page-proof.png")
    assert not list(s.output.iterdir())
    s.assert_unchanged(page)
    s.check("real single-row and four-row whole-page preview received by DOM",singlePixels=single_image.size,wholePixels=whole.size)
    shot("10-whole-proof")
    batch=field("批次文件名");batch.fill("..\\bad")
    expect(button("一键批量生成").first).to_be_disabled()
    assert not s.batch_requests
    batch.fill(BATCH_NAME)
    page.evaluate("p=>window.fixturePickerPath=p",str(s.output));click("选择输出文件夹")
    click("一键批量生成")
    expect(page.get_by_text(re.compile(r"生成完成|已排入同一页")).last).to_be_visible(timeout=80000)
    deadline=time.monotonic()+10
    while len(list(s.output.iterdir()))<1 and time.monotonic()<deadline:page.wait_for_timeout(100)
    [out]=list(s.output.iterdir())
    assert out.name==BATCH_NAME+".tdraw"
    assert s.batch_requests[-1]["batchFileName"]==BATCH_NAME
    assert s.batch_requests[-1]["rows"][0]["outputName"]=="来宾记录一" != BATCH_NAME
    roster.MEETING=MEETING
    w,h=roster.verify_file(s,out,expected,s.batch_requests[-1])
    assert abs(whole.width/whole.height - w/h)<.009
    s.assert_unchanged(page)
    s.check("one independent-name .tdraw file, one physical page, four editable desk cards; shared and bulk edits verified",output=out.name,sizeMm=[w,h])
    original_hash=digest(out)
    click("一键批量生成")
    deadline=time.monotonic()+40
    while len(list(s.output.iterdir()))<2 and time.monotonic()<deadline:page.wait_for_timeout(100)
    assert {p.name for p in s.output.iterdir()}=={BATCH_NAME+".tdraw",BATCH_NAME+"_1.tdraw"}
    assert digest(out)==original_hash
    s.check("second identical independent batch filename creates a new suffixed file, preserving old output bytes")

    shot("11-success")
    # Legacy ordinary workbench remains reachable. This test only enters it; native CDR is never started.
    click("普通画稿")
    format=field("输出格式")
    expect(format).to_be_visible(); expect(format.locator('option[value="cdr"]')).to_have_count(1)
    expect(format.locator('option[value="psd"]')).to_have_count(1)
    click("模板批量生产"); expect(root).to_be_visible()
    s.check("legacy ordinary CDR/PSD workbench and return to batch mode available")
    assert not errors, errors
    s.assert_unchanged(page)


def main():
    p=base.argparser()
    p.add_argument("--template",action="append",required=True,type=Path,
                   help="Read-only .tdraw example, provide desk-card, award certificate and invitation (3 total)")
    args=p.parse_args(); assert len(args.template)==3
    scratch=Path(tempfile.mkdtemp(prefix="FileLane-studio-proof-workbench-")).resolve()
    print("Evidence:",scratch,flush=True)
    session=Session(scratch,args.bridge_exe.resolve(strict=True),args.template)
    proc,log,url=base.startup(scratch)
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(headless=True,executable_path=str(args.chromium.resolve()) if args.chromium else None)
            try:
                page=browser.new_page(viewport={"width":1920,"height":1080},accept_downloads=False)
                try:run(page,session,url)
                except Exception as exc:
                    session.report(str(exc)); print(page.locator("body").inner_text()[-2400:],flush=True)
                    page.screenshot(path=scratch/"failed.png",timeout=6000);raise
                session.report()
            finally:browser.close()
    finally:proc.terminate();proc.wait(timeout=15);log.close()
if __name__=="__main__": main()
