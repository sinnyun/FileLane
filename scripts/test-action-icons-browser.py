"""Representative icon/accessible name and hit-test verification across three real Chromium workspaces.
Run from FileLane: python -B scripts/test-action-icons-browser.py
Private temp profile/port and synthetic file data; never run native/real file or archive actions."""
import asyncio, importlib.util, json, re
from pathlib import Path
import sys
sys.dont_write_bytecode=True
from playwright.async_api import expect
HERE=Path(__file__).resolve().parent
def load(name,path):
    spec=importlib.util.spec_from_file_location(name,HERE/path)
    m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m);return m
project=load("icons_project","test-project-markup-browser.py")
ui=project.host
library=load("icons_library","test-library-markup-isolated.py")
async def exercise(page,out,record):
    checks=[]
    def ok(name,count,**facts):
        checks.append(dict(check=name,samples=count,**facts))
        print("ICON_ACCEPTANCE",json.dumps(checks[-1],ensure_ascii=True),flush=True)
        (out/"action-icons-checks.json").write_text(json.dumps(checks,ensure_ascii=False,indent=2),encoding="utf8")
    samples=0
    async def glyph(loc,description,hit=True):
        nonlocal samples
        await expect(loc).to_be_visible()
        assert await loc.locator("svg").count()>0, f"Missing SVG: {description}"
        assert await loc.evaluate("""(e)=>{let a=e.getAttribute('aria-label')||e.getAttribute('title')||e.textContent.trim();return !!a}"""),f"Missing name: {description}"
        if hit:
            await loc.scroll_into_view_if_needed()
            assert await loc.evaluate("""e=>{let r=e.getBoundingClientRect(),c=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return c&&(e===c||e.contains(c))}"""),f"not hit-testable: {description}"
        samples+=1
    async def button(scope,name,hit=True):
        return await glyph(scope.get_by_role("button",name=name,exact=True).first,name,hit)
    async def summary(scope,prefix,hit=True):
        s=scope.locator("summary").filter(has_text=prefix).first
        if not await s.count():
            s=scope.locator('summary[aria-label^="'+prefix+'"]').first
        await glyph(s,prefix,hit)
        return s
    def group_count():return samples
    await page.evaluate("""([p,s])=>{localStorage.setItem('filelane:projects:v1',JSON.stringify([p]));localStorage.setItem('filelane:browser-workspace:v1',JSON.stringify(s))}""",[record["project"],ui.state(record)])
    await page.reload(wait_until="domcontentloaded")
    title=page.locator(".fl-titlebar");nav=title.get_by_label("工作空间")
    await nav.get_by_role("button",name="浏览",exact=True).click()
    for n in ("浏览","项目","项目库"):await button(nav,n)
    await button(title,"全局搜索")
    bw=page.get_by_test_id("browser-workspace")
    left=bw.get_by_test_id("bw-pane-left");right=bw.get_by_test_id("bw-pane-right")
    await expect(ui.item(left,"原浏览标记.txt")).to_be_visible(timeout=20000)
    await expect(ui.item(right,"聚焦图片.png")).to_be_visible(timeout=20000)
    for n in ("单栏","双栏","分栏列"):
        await button(bw.get_by_role("group",name="浏览布局"),n)
    for pane in (left,right):
        addr=pane.get_by_test_id("fb-address-bar")
        await button(addr,"复制路径")
        for n in ("排序，","分组，","视图模式"):
            t=await summary(addr,n)
            await t.click()
            pop=t.locator("..").locator(".fl-command-popover")
            await expect(pop).to_be_visible()
            btns=pop.locator("button:visible")
            for b in (await btns.all())[:3]:
                await glyph(b,(await b.inner_text()).strip(),False)
            await page.keyboard.press("Escape")
        await button(addr,"当前层")
    await ui.item(right,"聚焦图片.png").click()
    preview=bw.locator(".fl-bw-preview")
    for n in ("快速预览","默认打开","系统定位","重命名","复制","剪切","加入收集篮","复制到对侧","移动到对侧","删除"):
        await button(preview,n)
    await page.screenshot(path=out/"icons-browser.png")
    await ui.item(right,"聚焦图片.png").click(button="right")
    menu=page.get_by_test_id("browser-context-menu")
    await expect(menu).to_be_visible()
    for node in (await menu.get_by_role("menuitem").all())[:12]:
        await glyph(node,(await node.inner_text()).strip(),False)
    await page.screenshot(path=out/"icons-browser-menu.png")
    await page.keyboard.press("Escape")
    ok("browser tabs, address, independent sort/group/view menus, preview and file context menu",group_count())
    before=samples
    await title.get_by_role("button",name="设置",exact=True).click()
    settings=page.get_by_role("dialog",name="设置",exact=True)
    await expect(settings).to_be_visible()
    tabs=settings.get_by_role("tablist",name="设置分页")
    for n in ("界面与启动","文件与浏览","项目与画布","应用与更新","插件管理","系统与维护"):
        await glyph(tabs.get_by_role("tab",name=n,exact=True),n)
    await tabs.get_by_role("tab",name="界面与启动").click()
    await expect(settings.locator('[data-section-id="ui-theme"]')).to_be_visible()
    await expect(settings.locator('[data-section-id="program-privilege"]')).to_be_visible()
    await page.screenshot(path=out/"icons-settings-appearance.png")
    await tabs.get_by_role("tab",name="系统与维护",exact=True).click()
    for section in ("diagnostics","backup"):
        card=settings.locator('[data-section-id="'+section+'"]')
        await expect(card).to_be_visible()
        for b in (await card.locator("button.fl-setting-action").all())[:5]:await glyph(b,(await b.inner_text()).strip())
    await page.screenshot(path=out/"icons-settings.png")
    await settings.get_by_role("button",name="关闭设置",exact=True).click()
    ok("settings category and maintenance buttons",samples-before)
    before=samples
    await nav.get_by_role("button",name="项目",exact=True).click()
    await page.locator(".fl-project-home").get_by_text(record["project"]["name"],exact=True).first.click()
    canvas=page.get_by_test_id("rf-workspace")
    await expect(canvas).to_be_visible(timeout=20000)
    pane=canvas.locator(".react-flow__node[data-id='external-focus']")
    await expect(pane).to_be_visible()
    status=page.get_by_test_id("project-status-bar")
    for n in ("保存","浏览"):await button(status,n)
    tools=page.get_by_test_id("project-canvas-command-host").get_by_role("group",name="画布工具")
    for n in ("搜节点","路径修复","关联线","选中高亮"):await button(tools,n)
    await summary(tools,"镜头书签")
    trigger=pane.locator(".fl-rf-folder-header-actions .fl-folder-display summary")
    await glyph(trigger,"排列与显示")
    await trigger.click()
    popup=trigger.locator("..").locator(".fl-folder-display-meta")
    await expect(popup).to_be_visible()
    for n in ("分组","排序","版本显示"):
        loc=popup.get_by_label(n,exact=True)
        await expect(loc).to_be_visible()
        # Native option rendering cannot contain SVG; the surrounding visible field/label does.
        assert await loc.evaluate("""e=>!!(e.parentElement.querySelector('svg')||e.parentElement.parentElement.querySelector('svg'))"""),n
        samples+=1
    await page.screenshot(path=out/"icons-project.png")
    await page.keyboard.press("Escape")
    await expect(popup).not_to_be_visible()
    menu=pane.locator("[data-workbench-actions='external-focus']")
    await glyph(menu,"分区操作")
    await menu.click()
    work=page.locator("[data-workbench-menu='external-focus']")
    await expect(work).to_be_visible()
    for b in await work.get_by_role("button").all():await glyph(b,(await b.inner_text()).strip(),False)
    await page.keyboard.press("Escape")
    ok("project top toolbar, folder arrangement and division menu",samples-before)
    before=samples
    await library.seed(page,library.synthetic())
    await nav.get_by_role("button",name="项目库",exact=True).click()
    lib=page.locator(".fl-library")
    await expect(lib.get_by_test_id("fb-address-bar")).to_be_visible(timeout=20000)
    mgmt=await summary(lib,"库管理")
    await button(lib,"任务记录")
    await mgmt.click()
    for n in ("防删锁与迁移","归档策略","进行中项目归档"):await button(lib,n)
    await page.keyboard.press("Escape")
    addr=lib.get_by_test_id("fb-address-bar")
    for n in ("排序，","分组，","视图模式","筛选与集合"):await summary(addr,n)
    inspector=lib.locator(".lib-project-inspector")
    for n in ("复制路径","在浏览中打开","在画布打开","资源管理器","解除防删锁","只读挂载","挂载全部版本"):
        await button(inspector,n,False)
    # The first real screenshot exposed an icon rendered above its label in
    # this inspector, making each action two rows. Verify actual line geometry.
    inline_controls=[inspector.get_by_role("button",name=n,exact=True) for n in
                     ("复制路径","在浏览中打开","在画布打开","资源管理器","解除防删锁","只读挂载","挂载全部版本")]
    for loc in inline_controls:
        await expect(loc).to_be_visible()
        geometry=await loc.evaluate("""e=>{
            const svg=e.querySelector('svg'), range=document.createRange();
            const walker=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);
            let node;
            while(node=walker.nextNode()) if(node.textContent.trim()){range.selectNodeContents(node);break}
            const a=svg.getBoundingClientRect(),b=range.getBoundingClientRect();
            return {gap:Math.abs((a.y+a.height/2)-(b.y+b.height/2)),aHeight:a.height,bHeight:b.height}
        }""")
        assert geometry["gap"]<10,(await loc.inner_text(),geometry)
    await page.screenshot(path=out/"icons-library.png")
    for t in await inspector.locator("summary").all():
        if await t.is_visible():await glyph(t,(await t.inner_text()).strip(),False)
    calls=await page.evaluate("window.__libraryUiTestHost")
    assert not [a for c,a in calls if c=="library:archive" and a not in ("status","lockStatus")],calls
    ok("library navigation, address, inspector/lock controls, and safe menu entries",samples-before,archiveWrites=0)
    print("PASS",samples,"representative named glyph samples",flush=True)
if __name__=="__main__":
    ui.fixture=project.fixture;ui.exercise=exercise
    asyncio.run(ui.browser_only())
