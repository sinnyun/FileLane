"""Private native smoke for blank-region file marquee and explicit folder-title dragging."""
import json
from playwright.async_api import expect

async def run(page,out,api):
    a=api.FIXTURE["a"]
    await api.open_project(page,a)
    canvas=page.locator(".react-flow")
    def node(id_):return page.locator(f'.react-flow__node[data-id="{id_}"]')
    def at(doc,id_):return next(i for i in doc["items"] if i["id"]==id_)
    async def selected(id_):
        n=node(id_)
        title=n.locator(".fl-rf-folder-title").first
        await expect(title).to_be_visible(timeout=12000)
        if id_.startswith("existing-managed"):
            await page.mouse.click(*(await region_point(n,id_)))
        else:
            await title.click()
        await expect(page.locator(f'.react-flow__node[data-id="{id_}"].selected')).to_have_count(1,timeout=7000)
        await expect(n.locator(".fl-rf-folder-split")).to_have_attribute("data-folder-blank-marquee","true")
        return n
    async def region_point(n,id_,focus=False):
        selector=".fl-working .fl-rf-folder-content" if focus else ".fl-rf-folder-body .fl-rf-folder-content"
        region=n.locator(selector).first
        await expect(region).to_be_visible(timeout=12000)
        rr=await region.bounding_box();assert rr
        for fy in (.82,.63,.45,.25):
            for fx in (.8,.6,.45,.25):
                xy=(rr["x"]+rr["width"]*fx,rr["y"]+rr["height"]*fy)
                actual=await page.evaluate("""([x,y])=>{const e=document.elementFromPoint(x,y);
                  return {id:e?.closest('.react-flow__node')?.dataset.id,zone:!!e?.closest('.fl-rf-folder-content'),
                  focus:!!e?.closest('.fl-working'),blocked:!!e?.closest('.fl-rf-folder-tile,.fl-rf-folder-list-row,.fl-rf-folder-stack-card,button,input,select,[role=separator],[data-wb-relation-port],.fl-grid-selection,.react-flow__handle,.fl-rf-folder-remote-error'),cls:e?.className}}""",xy)
                if actual.get("id")==id_ and actual.get("zone") and actual.get("focus")==focus and not actual.get("blocked"):
                    print("BLANK target",id_,focus,actual,xy,flush=True)
                    return xy
        raise AssertionError(f"Cannot expose true blank {'focus' if focus else 'main'} region of {id_}")
    async def pointer(start,end,cancel=False,preview=False,marquee=False):
        await page.mouse.move(*start);await page.mouse.down()
        try:
            await page.mouse.move(*end,steps=14)
            if preview:
                await expect(page.get_by_test_id("workbench-preview")).to_be_visible(timeout=7000)
                await page.screenshot(path=out/"24-folder-managed-preview.png")
            if marquee:
                await expect(page.locator("[data-marquee-overlay]")).to_be_visible(timeout=7000)
                assert await page.get_by_test_id("workbench-preview").count()==0
            if cancel:await page.keyboard.press("Escape")
        finally:await page.mouse.up()
    async def marquee_files(id_,use_focus,image):
        n=await selected(id_)
        old=api.document(a);start=await region_point(n,id_,use_focus)
        area=n.locator((".fl-working" if use_focus else ".fl-rf-folder-body")+" .fl-rf-folder-content").first
        tiles=area.locator("[data-grid-key]")
        target=key=None
        for i in range(await tiles.count()):
            tile=tiles.nth(i);b=await tile.bounding_box()
            if not b:continue
            xy=(b["x"]+b["width"]*.5,b["y"]+b["height"]*.5)
            hit=await page.evaluate("([x,y]) => document.elementFromPoint(x,y)?.closest('[data-grid-key]')?.dataset.gridKey",xy)
            if hit and abs(xy[0]-start[0])>8 and abs(xy[1]-start[1])>8:
                target,key=xy,hit;break
        assert target and key,"No visible file for actual marquee"
        camera=await api.stable_camera(page)
        await pointer(start,target,marquee=True)
        await expect(area.locator("[data-grid-selected=true]").first).to_be_visible(timeout=7000)
        assert key in await area.locator("[data-grid-selected=true]").evaluate_all("els=>els.map(e=>e.dataset.gridKey)")
        await page.wait_for_timeout(500)
        after=api.document(a)
        assert after["relations"]==old["relations"] and after["extensions"]==old["extensions"]
        assert all(at(after,i["id"])["position"]==i["position"] for i in old["items"])
        assert await api.stable_camera(page)==camera
        await page.screenshot(path=out/image)
    await marquee_files("existing-free-ref",False,"22-folder-marquee-main.png")
    await marquee_files("wheel-mix-upper",True,"23-folder-marquee-focus.png")
    await marquee_files("existing-managed-ref",False,"24-folder-marquee-managed.png")
    # Free folders still move with their own title, never by sweeping the files.
    free=await selected("existing-free-ref");box=await free.locator(".fl-rf-folder-title").first.bounding_box();assert box
    start=(box["x"]+box["width"]*.45,box["y"]+box["height"]*.5)
    old=api.document(a);camera=await api.stable_camera(page)
    await pointer(start,(start[0]+35,start[1]+18))
    after=await api.persist(page,a,lambda d:at(d,"existing-free-ref")["position"]!=at(old,"existing-free-ref")["position"])
    assert after["relations"]==old["relations"] and await api.stable_camera(page)==camera
    assert all(at(after,i["id"])["position"]==i["position"] for i in old["items"] if i["id"]!="existing-free-ref")
    # The selected folder's overflow scrollbar is not a drag surface.
    scroll_node=await selected("wheel-mix-upper")
    grid=scroll_node.locator(".fl-rf-folder-body .fl-rf-folder-grid--virtual").first
    dims=await grid.evaluate("e=>({w:e.offsetWidth-e.clientWidth,h:e.clientHeight,scroll:e.scrollHeight,top:e.scrollTop})")
    rr=await grid.bounding_box();assert rr and dims["w"]>1 and dims["scroll"]>dims["h"]
    scale=rr["height"]/dims["h"]
    thumb=max(18,dims["h"]*dims["h"]/dims["scroll"])
    progress=dims["top"]/max(1,dims["scroll"]-dims["h"])
    scrollbar=(rr["x"]+rr["width"]-dims["w"]*scale/2,
               rr["y"]+(progress*(dims["h"]-thumb)+thumb/2)*scale)
    old=api.document(a);camera=await api.stable_camera(page)
    await pointer(scrollbar,(scrollbar[0],scrollbar[1]+28))
    await page.wait_for_timeout(500)
    assert at(api.document(a),"wheel-mix-upper")["position"]==at(old,"wheel-mix-upper")["position"]
    assert await api.stable_camera(page)==camera
    print("BLANK scrollbar drag retains folder position",dims,await grid.evaluate("e=>e.scrollTop"),flush=True)
    # A real file tile still uses the original isolated file-reference interaction.
    free=await selected("existing-free-ref")
    content=free.get_by_text("old-free-source.txt",exact=True)
    await expect(content).to_be_visible(timeout=8000)
    source=await content.bounding_box();assert source
    start=(source["x"]+source["width"]*.5,source["y"]+source["height"]*.5)
    actual=await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.closest('.fl-rf-folder-tile,.fl-rf-folder-list-row')?.textContent",[start[0],start[1]])
    assert "old-free-source.txt" in (actual or "")
    bounds=await canvas.bounding_box();assert bounds
    target=None
    for fx in (.15,.35,.55,.75):
        for fy in (.15,.4,.6,.78):
            xy=(bounds["x"]+bounds["width"]*fx,bounds["y"]+bounds["height"]*fy)
            if await page.evaluate("([x,y])=>document.elementFromPoint(x,y)?.classList.contains('react-flow__pane')",xy):
                target=xy;break
        if target:break
    assert target,"No real empty-canvas file-reference drop target"
    old=api.document(a);original_position=at(old,"existing-free-ref")["position"]
    path=api.FIXTURE["existing_free"]/"old-free-source.txt"
    await pointer(start,target)
    def added(d):
        return [i for i in d["items"] if i["kind"]=="file" and i.get("sourcePath") and api.canonical(i["sourcePath"])==api.canonical(path)]
    fresh=await api.persist(page,a,lambda d:len(added(d))==len(added(old))+1)
    assert added(fresh)[-1]["metadata"].get("isRef") is True
    assert at(fresh,"existing-free-ref")["position"]==original_position
    await page.screenshot(path=out/"24b-folder-file-card-reference.png")
    # Managed partition movement is now explicit: drag its title, not its file region.
    managed=await selected("existing-managed-ref")
    box=await managed.locator(".fl-rf-folder-title").first.bounding_box();assert box
    start=(box["x"]+box["width"]*.5,box["y"]+box["height"]*.5)
    target_box=await node("existing-managed-ref-2").bounding_box();assert target_box
    end=(target_box["x"]+target_box["width"]*.5,target_box["y"]+target_box["height"]*.5)
    before=api.document(a);camera=await api.stable_camera(page)
    await pointer(start,end,cancel=True,preview=True)
    await expect(page.get_by_test_id("workbench-preview")).to_have_count(0)
    await page.wait_for_timeout(800)
    after=api.document(a)
    assert after["extensions"]==before["extensions"] and after["relations"]==before["relations"]
    assert {i["id"]:i["position"] for i in after["items"]}=={i["id"]:i["position"] for i in before["items"]}
    assert await api.stable_camera(page)==camera
    # Repeat the same physically verified managed gesture, this time releasing
    # onto the other pane so the controller genuinely commits a swap.
    managed=await selected("existing-managed-ref")
    box=await managed.locator(".fl-rf-folder-title").first.bounding_box();assert box
    start=(box["x"]+box["width"]*.5,box["y"]+box["height"]*.5)
    target_box=await node("existing-managed-ref-2").bounding_box();assert target_box
    end=(target_box["x"]+target_box["width"]*.5,target_box["y"]+target_box["height"]*.5)
    await pointer(start,end,preview=True)
    swapped=await api.persist(page,a,lambda d:at(d,"existing-managed-ref")["position"]!=at(before,"existing-managed-ref")["position"])
    assert at(swapped,"existing-managed-ref")["position"]==at(before,"existing-managed-ref-2")["position"]
    assert at(swapped,"existing-managed-ref-2")["position"]==at(before,"existing-managed-ref")["position"]
    assert all(at(swapped,i["id"])["position"]==i["position"] for i in before["items"] if i["id"] not in ("existing-managed-ref","existing-managed-ref-2"))
    assert swapped["relations"]==before["relations"] and await api.stable_camera(page)==camera
    await page.screenshot(path=out/"24c-folder-managed-swap.png")
    await page.get_by_role("button",name="撤销",exact=True).first.click()
    restored=await api.persist(page,a,lambda d:d["extensions"]==before["extensions"])
    assert {i["id"]:i["position"] for i in restored["items"]}=={i["id"]:i["position"] for i in before["items"]}
    api.verify_source_files(json.loads((out/"source-before.json").read_text(encoding="utf8")),api.fingerprints(api.FIXTURE["root"]))
    print("MARQUEE PASS: free/managed main and focus blanks select actual files without folder movement; title drags and managed swap/Escape remain independent, original file reference preserved",flush=True)
