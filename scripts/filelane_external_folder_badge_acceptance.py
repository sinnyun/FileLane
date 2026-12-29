"""Private native exterior-folder marker and workbench treatment acceptance."""
import json
from playwright.async_api import expect

def tree_has(tree,id_):
    if not tree:return False
    if tree["kind"]=="folder":return tree["id"]==id_ or tree_has(tree.get("nested"),id_)
    if tree["kind"]=="split":return tree_has(tree["first"],id_) or tree_has(tree["second"],id_)
    return False

async def markup(page,id_,external=True):
    n=page.locator(f'.react-flow__node[data-id="{id_}"]')
    await expect(n).to_be_visible(timeout=15000)
    classified=n.locator('[data-folder-reference="external"]')
    marker=n.locator("[data-folder-reference-marker]")
    if not external:
        await expect(classified).to_have_count(0)
        await expect(marker.filter(has_text="外联")).to_have_count(0)
        return n,None,None
    await expect(classified).to_have_count(1)
    await expect(marker).to_be_visible(timeout=10000)
    assert "外联" in (await marker.text_content() or "")
    label=(await marker.get_attribute("aria-label") or "")+" "+(await marker.get_attribute("title") or "")
    assert "外联" in label and ("outside" in label or "外联" in label)
    return n,classified,marker

async def styling(n,classified):
    # Confirm actual rendered treatment, not only class names.
    return await classified.evaluate("""e=>{const p=getComputedStyle(e),b=getComputedStyle(e,'::before'),a=getComputedStyle(e,'::after');
       const pack=x=>({top:x.borderTopStyle,right:x.borderRightStyle,bottom:x.borderBottomStyle,left:x.borderLeftStyle,
         topWidth:x.borderTopWidth,bottomWidth:x.borderBottomWidth,leftWidth:x.borderLeftWidth,
         color:x.borderColor,display:x.display,content:x.content,bg:x.backgroundImage,shadow:x.boxShadow,
         outline:x.outlineStyle});
       const base=e.closest('.fl-rf-workbench-pane');
       return {base:pack(base?getComputedStyle(base):p),inner:pack(p),before:pack(b),after:pack(a),
         accent:p.getPropertyValue('--fl-wb-accent').trim(),
         family:e.dataset.workbenchFamily||e.closest('[data-workbench-family]')?.dataset.workbenchFamily}}""")

def dashed(v):
    return any("dashed" in (x["top"],x["right"],x["bottom"],x["left"]) or "repeating-linear-gradient" in x["bg"] for x in (v["base"],v["before"],v["after"]))

def single_managed_contour(value):
    # The reference uses the pane's own family-colored boundary; the internal
    # split and reference pseudo-elements must no longer trace another ring.
    outer,inner=value["base"],value["inner"]
    assert all(outer[side]=="dashed" for side in ("top","right","bottom","left"))
    assert 0.45<=float(outer["topWidth"].removesuffix("px"))<=1.05 and outer["shadow"]=="none" and outer["outline"]=="none"
    assert inner["topWidth"]=="0px" and inner["outline"]=="none"
    assert value["before"]["content"] in ("none","normal")
    assert value["after"]["content"] in ("none","normal")

async def run(page,out,api):
    a=api.FIXTURE["a"]
    await api.open_project(page,a)
    doc=api.document(a);ext=api.refs(doc,api.FIXTURE["external"])[0];id_=ext["id"]
    new,classified,badge=await markup(page,id_)
    old_free,old_free_style,_=await markup(page,"existing-free-ref")
    old_managed,managed_class,_=await markup(page,"existing-managed-ref")
    internal,_,_=await markup(page,"ordinary-internal-folder",False)
    free_style=await styling(new,classified)
    legacy_free_style=await styling(old_free,old_free_style)
    managed_style=await styling(old_managed,managed_class)
    print("EXTERNAL free/legacy/managed actual CSS",free_style,legacy_free_style,managed_style,flush=True)
    assert dashed(free_style) and dashed(legacy_free_style)
    assert not free_style["family"] and not legacy_free_style["family"]
    assert managed_style["accent"] and managed_style["family"] and dashed(managed_style)
    single_managed_contour(managed_style)
    await page.screenshot(path=out/"25-external-badge-free-and-internal.png")
    # The existing real “加入主容器” action preserves the physical reference.
    handle=new.locator(f'[data-workbench-handle="{id_}"]')
    await expect(handle).to_be_visible(timeout=8000)
    # A distant upper-right reference can overlap the existing fixed edge legend.
    # Physically pan the true canvas until the button receives pointer hit-testing.
    canvas=page.locator(".react-flow")
    async def blank():
        cr=await canvas.bounding_box();assert cr
        for fx in (.22,.36,.5,.65):
            for fy in (.12,.28,.45,.68):
                xy=(cr["x"]+cr["width"]*fx,cr["y"]+cr["height"]*fy)
                if await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.classList.contains('react-flow__pane')",xy):return xy
    chosen=None
    for _ in range(5):
        rr=await handle.bounding_box();cr=await canvas.bounding_box();assert rr and cr
        xy=(rr["x"]+rr["width"]*.5,rr["y"]+rr["height"]*.5)
        hit=await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.closest('[data-workbench-handle]')?.dataset.workbenchHandle",xy)
        if hit==id_:chosen=xy;break
        start=await blank()
        assert start,"No unobstructed canvas point to expose reference"
        dx=max(-180,min(180,cr["x"]+cr["width"]*.55-xy[0]))
        dy=max(-150,min(150,cr["y"]+cr["height"]*.45-xy[1]))
        await page.mouse.move(*start);await page.mouse.down()
        try:await page.mouse.move(start[0]+dx,start[1]+dy,steps=12)
        finally:await page.mouse.up()
        await api.stable_camera(page)
    assert chosen is not None,"Reference add button remains obscured by fixed UI"
    print("EXTERNAL actual Add to workbench pointer",chosen,flush=True)
    await page.mouse.click(*chosen)
    after=await api.persist(page,a,lambda d:tree_has(d.get("extensions",{}).get("feature-folder-workbench",{}).get("root"),id_))
    now=api.refs(after,api.FIXTURE["external"])[0]
    assert now["id"]==id_ and api.canonical(now["sourcePath"])==api.canonical(ext["sourcePath"])
    assert now["metadata"].get("externalFolderReference") is True and now["metadata"].get("isRef") is True
    assert now["metadata"].get("folderGridTileSize")==ext["metadata"].get("folderGridTileSize")
    await page.get_by_role("button",name="定位主工作台",exact=True).click();await api.stable_camera(page)
    new,classified,badge=await markup(page,id_)
    joined_style=await styling(new,classified)
    old_managed,managed_class,_=await markup(page,"existing-managed-ref")
    after_managed=await styling(old_managed,managed_class)
    assert joined_style["accent"] and joined_style["family"] and dashed(joined_style)
    single_managed_contour(joined_style)
    assert managed_style["accent"]==after_managed["accent"] and managed_style["family"]==after_managed["family"]
    await page.screenshot(path=out/"26-external-badge-joined-workbench.png")
    for _ in range(5):
        detail=await page.locator(".react-flow__viewport").get_attribute("data-workbench-detail")
        if detail=="overview":break
        await page.locator(".react-flow__controls-zoomout").click();await api.stable_camera(page)
    await expect(page.locator(".react-flow__viewport")).to_have_attribute("data-workbench-detail","overview")
    await markup(page,id_)
    await markup(page,"existing-managed-ref")
    await page.screenshot(path=out/"27-external-badge-overview.png")
    info=dict(id=id_,accent=joined_style["accent"],family=joined_style["family"],
              legacyAccent=managed_style["accent"],legacyFamily=managed_style["family"])
    (out/"expected-badges.json").write_text(json.dumps(info,ensure_ascii=False),encoding="utf8")
    print("BADGE PASS: external old/new free and managed labels, internal lacks marker, existing add preserves ID/path/pref, overview and independent workbench theme accent",flush=True)

async def cold(page,out,api):
    a=api.FIXTURE["a"]
    expected=json.loads((out/"expected-badges.json").read_text(encoding="utf8"))
    doc=api.document(a)
    assert tree_has(doc["extensions"]["feature-folder-workbench"]["root"],expected["id"])
    await api.open_project(page,a)
    await page.get_by_role("button",name="定位主工作台",exact=True).click();await api.stable_camera(page)
    n,c,_=await markup(page,expected["id"])
    now=await styling(n,c)
    old,c2,_=await markup(page,"existing-managed-ref")
    legacy=await styling(old,c2)
    assert (now["accent"],now["family"])==(expected["accent"],expected["family"])
    assert (legacy["accent"],legacy["family"])==(expected["legacyAccent"],expected["legacyFamily"])
    assert dashed(now) and dashed(legacy)
    single_managed_contour(now)
    single_managed_contour(legacy)
    await page.screenshot(path=out/"28-external-badge-cold-reopened.png")
    print("BADGE COLD: joined reference persisted inside workbench with external marker and original color hierarchy",flush=True)
