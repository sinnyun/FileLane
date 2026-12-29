"""Native transparent top-level divider acceptance on a dedicated synthetic project."""
from playwright.async_api import expect

async def run(page,out,api):
    a,g=api.FIXTURE["a"],api.FIXTURE["g"]
    await api.open_project(page,a)
    focus=page.locator('.react-flow__node[data-id="wheel-focus-folder"] .fl-working-splitter')
    await expect(focus).to_be_visible(timeout=12000)
    f=await focus.evaluate("e=>{let p=getComputedStyle(e,'::after');return {content:p.content,display:p.display,bg:p.backgroundColor}}")
    assert f["content"] not in ("none","normal") and f["display"]!="none"
    await api.open_project(page,g)
    await page.get_by_role("button",name="定位主工作台",exact=True).click()
    await api.stable_camera(page)
    top=page.get_by_test_id("workbench-divider-topHot")
    nested=page.get_by_test_id("workbench-divider-nestedHot")
    outer=page.get_by_test_id("workbench-resize-right")
    await expect(top).to_have_attribute("data-workbench-gutter","true")
    await expect(nested).to_be_visible(timeout=10000)
    assert await nested.get_attribute("data-workbench-gutter") is None
    await expect(outer).to_be_visible()
    async def appearance(loc):
        return await loc.evaluate("""e=>{const pack=s=>({bg:s.backgroundColor,content:s.content,
          display:s.display,opacity:s.opacity,shadow:s.boxShadow,border:s.borderTopStyle,cursor:s.cursor});
          return {base:pack(getComputedStyle(e)),before:pack(getComputedStyle(e,'::before')),after:pack(getComputedStyle(e,'::after'))}}""")
    idle=await appearance(top)
    assert idle["base"]["bg"] in ("rgba(0, 0, 0, 0)","transparent")
    assert idle["base"]["shadow"]=="none" and idle["base"]["border"]=="none"
    assert idle["base"]["cursor"]=="ew-resize"
    assert all(idle[k]["content"]=="none" and idle[k]["display"]=="none" for k in ("before","after"))
    for loc in (nested,outer):
        other=await appearance(loc)
        assert any(other[k]["display"]!="none" and other[k]["content"]!="none" for k in ("before","after"))
    node=lambda id_:page.locator(f'.react-flow__node[data-id="{id_}"]')
    async def spacing():
        z=await page.locator(".react-flow__viewport").evaluate("e=>new DOMMatrix(getComputedStyle(e).transform).a")
        a1,a2,b=await node("GTop").bounding_box(),await node("GChild").bounding_box(),await node("GRight").bounding_box()
        assert a1 and a2 and b
        gap=(b["x"]-a1["x"]-a1["width"])/z
        child=(a2["y"]-a1["y"]-a1["height"])/z
        assert abs(gap-16)<1 and abs(child)<1
        return z
    z=await spacing()
    r=await top.bounding_box();assert r
    start=(r["x"]+r["width"]*.5,r["y"]+r["height"]*.31)
    hit=await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.closest('[role=separator]')?.dataset.testid",start)
    assert hit=="workbench-divider-topHot","Transparent hit zone is not actually interactive"
    await page.mouse.move(*start)
    hover=await appearance(top)
    assert all(hover[k]["content"]=="none" and hover[k]["display"]=="none" for k in ("before","after"))
    await page.screenshot(path=out/"29-divider-transparent-hover.png")
    def layout(d):return d["extensions"]["feature-folder-workbench"]
    before=api.document(g);old=layout(before)["root"]["cut"];camera=await api.stable_camera(page)
    await page.mouse.down()
    try:await page.mouse.move(start[0]+32*z,start[1],steps=14)
    finally:await page.mouse.up()
    after=await api.persist(page,g,lambda d:abs(layout(d)["root"]["cut"]-old)>8)
    assert abs(layout(after)["root"]["cut"]-old-32)<2
    assert layout(after)["width"]==layout(before)["width"] and await api.stable_camera(page)==camera
    await spacing()
    cut=layout(after)["root"]["cut"];await top.focus();await page.keyboard.press("ArrowLeft")
    await api.persist(page,g,lambda d:abs(layout(d)["root"]["cut"]-cut+16)<.01)
    await top.focus();await page.keyboard.press("ArrowRight")
    await api.persist(page,g,lambda d:abs(layout(d)["root"]["cut"]-cut)<.01)
    assert await api.stable_camera(page)==camera
    await spacing()
    await page.screenshot(path=out/"30-divider-transparent-resized.png")
    print("DIVIDER PASS: actual transparent hover/hit col-axis drag +32 and keyboard ±16, gap16/child0 stable, nested/outer/focus lines unaffected",flush=True)
