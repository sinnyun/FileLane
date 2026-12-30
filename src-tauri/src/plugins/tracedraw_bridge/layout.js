(function (p) {
  if (ActiveDocument.Name !== p.title || ActivePage.Shapes.Count !== 0 ||
      Math.abs(ActivePage.SizeWidth - p.width_mm) > 0.01 ||
      Math.abs(ActivePage.SizeHeight - p.height_mm) > 0.01) {
    throw new Error('活动画稿已改变，已停止排版');
  }
  const w = p.width_mm, h = p.height_mm, u = Math.min(w, h) / 100;
  const v = p.values, items = [];
  const ink = Color.RGB(23, 37, 58), paper = Color.RGB(245, 247, 251);
  const hex = /^#[0-9a-f]{6}$/i.test(v['主题色']) ? v['主题色'] : '#1d4ed8';
  const accent = Color.RGB(parseInt(hex.slice(1,3),16), parseInt(hex.slice(3,5),16), parseInt(hex.slice(5),16));
  const title = v['主标题'] || p.title;
  const motif = !v['主图'] && v['几何配图'] === true;
  function mixTone(toward, weight) {
    const tint = (off) => Math.round(parseInt(hex.slice(off, off+2),16)*(1-weight) + toward*weight);
    return Color.RGB(tint(1), tint(3), tint(5));
  }
  function add(s, name, fill) {
    s.Name = name;
    if (fill) s.Fill.ApplyUniformFill(fill);
    items.push(s);
    return s;
  }
  function box(x,y,b,d,color,name) {
    const s = add(ActiveLayer.CreateRectangle(x,h-y-d,b,d),name,color);
    s.Outline.SetProperties(0, color);
  }
  function text(value,x,y,b,d,size,color,name) {
    if (!value) return;
    const s = add(ActiveLayer.CreateArtisticText(0,0,String(value),'Microsoft YaHei',size*u),name,color);
    const scale = Math.min(1,b/s.SizeWidth,d/s.SizeHeight);
    if (scale < 1) s.SetSize(s.SizeWidth*scale,s.SizeHeight*scale);
    s.SetPosition(x,h-y-(d+s.SizeHeight)/2);
  }
  function image(x,y,b,d) {
    if (motif) {
      box(x,y,b,d,mixTone(255, .82),'FL_MOTIF_BACK');
      box(x+b*.08,y+d*.12,b*.46,d*.44,accent,'FL_MOTIF_ACCENT_1');
      box(x+b*.41,y+d*.38,b*.51,d*.49,mixTone(0, .32),'FL_MOTIF_INK');
      box(x+b*.08,y+d*.66,b*.23,d*.20,accent,'FL_MOTIF_ACCENT_2');
      return;
    }
    if (!v['主图']) return;
    const s = add(ActiveLayer.ImportBitmap(v['主图']),'@image:主图');
    const k = Math.min(b/s.SizeWidth,d/s.SizeHeight);
    s.SetSize(s.SizeWidth*k,s.SizeHeight*k);
    s.Outline.SetProperties(0, paper);
    s.SetPosition(x+(b-s.SizeWidth)/2,h-y-(d+s.SizeHeight)/2);
  }
  if (p.layout === 'material') {
    box(0,0,w,10*u,paper,'LF_MATERIAL_BAND');
    box(0,0,u,10*u,accent,'LF_ACCENT');
    text(v['序号'],2*u,0,6*u,10*u,5,accent,'LF_PAGE_NUMBER');
    text(title,10*u,u,w*.32,5*u,5.6,ink,'LF_PAGE_TITLE');
    text(v['项目名称'],10*u,6*u,w*.32,3*u,3.2,accent,'LF_PROJECT_NAME');
    text(v['规格'],w*.46,0,w*.52,10*u,4.1,ink,'LF_MATERIAL_SPEC');
    image(3*u,13*u,w-6*u,h-16*u);
  } else if (p.layout === 'poster') {
    box(0,0,w,h,paper,'FL_BACKGROUND');
    box(0,0,w,2*u,accent,'LF_ACCENT');
    const hasPicture = !!v['主图'] || motif;
    const split = w >= h && hasPicture;
    const b = split ? w*.43 : w-12*u;
    const top = !split && hasPicture ? h*.56 : h*.26;
    if (split) image(w*.52,6*u,w*.43,h-12*u);
    else image(6*u,6*u,b,h*.45);
    text(v['项目名称'],6*u,top,b,5*u,5,accent,'LF_PROJECT_NAME');
    text(title,6*u,top+7*u,b,15*u,19,ink,'LF_PAGE_TITLE');
    text(v['副标题'],6*u,top+24*u,b,8*u,7,ink,'$副标题');
    text(v['备注'],6*u,h-10*u,b,5*u,4,accent,'LF_FIELD_NOTE');
  } else {
    text(title,5*u,h*.32,w-10*u,h*.25,28,accent,'LF_PAGE_TITLE');
    text(v['副标题'],5*u,h*.60,w-10*u,h*.12,10,ink,'$副标题');
  }
  items[0].CreateSelection();
  for (let i=1;i<items.length;i++) items[i].AddToSelection();
  if (items.length > 1) ActiveSelection.Group().Name = 'TPL_' + p.layout.toUpperCase() + '_FileLane';
  print(JSON.stringify({layout:p.layout, count:items.length}));
})(__FILELANE_PARAMS__);
