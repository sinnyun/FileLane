//! Built-in TraceDraw JavaScript templates and safe parameter injection.

use serde_json::Value;

pub const SCRIPT_PING_CHECK: &str = r#"
(function() {
  return JSON.stringify({ ok: true, engine: 'tracedraw' });
})();
"#;

pub const SCRIPT_INSPECT_DOCUMENT: &str = r#"
(function() {
  const doc = typeof ActiveDocument !== 'undefined' ? ActiveDocument : null;
  if (!doc) return JSON.stringify({ ok: false, error: 'No active document' });
  const pages = [];
  const pageCount = doc.Pages && doc.Pages.Count ? doc.Pages.Count : 0;
  for (let i = 1; i <= pageCount; i++) {
    const p = doc.Pages.Item(i);
    const layers = [];
    const layerCount = p.Layers && p.Layers.Count ? p.Layers.Count : 0;
    for (let j = 1; j <= layerCount; j++) {
      const l = p.Layers.Item(j);
      layers.push({ name: l.Name || '', visible: Boolean(l.Visible) });
    }
    pages.push({
      index: i,
      name: p.Name || ('Page ' + i),
      width: p.SizeWidth || 0,
      height: p.SizeHeight || 0,
      layers: layers
    });
  }
  return JSON.stringify({
    ok: true,
    name: doc.Name || '',
    pageCount: pageCount,
    pages: pages
  });
})();
"#;

/// Skeleton slot scanner for scripted `.cdr` templates (`@text:`, `@image:`,
/// `@color:`, `@stroke:`, `@toggle:`, `@size:`, `@frame:`, `{{key}}`).
pub const SCRIPT_SCAN_TEMPLATE_SLOTS: &str = r#"
(function() {
  const doc = typeof ActiveDocument !== 'undefined' ? ActiveDocument : null;
  if (!doc) return JSON.stringify({ ok: false, error: 'No active document', slots: [] });
  const slots = [];
  const seen = {};
  function addSlot(key, kind, label, pageIndex, layerName, defaultValue) {
    const dedup = kind + ':' + key;
    if (seen[dedup]) return;
    seen[dedup] = true;
    slots.push({
      key: key,
      kind: kind,
      label: label || key,
      pageIndex: pageIndex,
      layerName: layerName || '',
      defaultValue: defaultValue == null ? '' : String(defaultValue)
    });
  }
  function parseName(name, pageIndex, layerName, textContent) {
    if (!name) return;
    const prefix = /^@(text|image|color|stroke|toggle|size|frame):(.+)$/i.exec(String(name).trim());
    if (prefix) {
      addSlot(prefix[2].trim(), prefix[1].toLowerCase(), prefix[2].trim(), pageIndex, layerName, textContent);
      return;
    }
    const re = /\{\{\s*([^}]+?)\s*\}\}/g;
    let m;
    while ((m = re.exec(String(name))) !== null) {
      addSlot(m[1].trim(), 'text', m[1].trim(), pageIndex, layerName, name);
    }
  }
  const pageCount = doc.Pages && doc.Pages.Count ? doc.Pages.Count : 0;
  for (let i = 1; i <= pageCount; i++) {
    const p = doc.Pages.Item(i);
    const layerCount = p.Layers && p.Layers.Count ? p.Layers.Count : 0;
    for (let j = 1; j <= layerCount; j++) {
      const l = p.Layers.Item(j);
      parseName(l.Name, i, l.Name, '');
      const shapeCount = l.Shapes && l.Shapes.Count ? l.Shapes.Count : 0;
      for (let k = 1; k <= shapeCount; k++) {
        const s = l.Shapes.Item(k);
        let txt = '';
        try {
          if (s.Text && s.Text.Story && s.Text.Story.Text) txt = String(s.Text.Story.Text);
        } catch (_) {}
        parseName(s.Name, i, l.Name, txt);
        if (txt) parseName(txt, i, l.Name, txt);
      }
    }
  }
  return JSON.stringify({ ok: true, slots: slots });
})();
"#;

pub const SCRIPT_APPLY_TEMPLATE_ROW: &str = r#"
(function() {
  const params = typeof __FILELANE_PARAMS__ !== 'undefined' ? __FILELANE_PARAMS__ : {};
  const values = params.values || {};
  const fitToA3 = Boolean(params.fitToA3);
  const targetWidthMm = Number(params.widthMm || 0);
  const targetHeightMm = Number(params.heightMm || 0);
  const doc = typeof ActiveDocument !== 'undefined' ? ActiveDocument : null;
  if (!doc) return JSON.stringify({ ok: false, error: 'No active document', appliedCount: 0, warnings: [] });

  let appliedCount = 0;
  const warnings = [];

  function parseHexRgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }

  function applyPrefix(kind, key, layer, shape) {
    if (!Object.prototype.hasOwnProperty.call(values, key)) return false;
    const val = values[key];
    if (kind === 'text') {
      if (shape && shape.Text && shape.Text.Story) {
        shape.Text.Story.Text = String(val == null ? '' : val);
        appliedCount++;
        return true;
      }
      return false;
    }
    if (kind === 'toggle') {
      const visible = val === true || val === 'true' || val === '1' || val === 1;
      if (shape && typeof shape.Visible !== 'undefined') shape.Visible = visible;
      else if (layer && typeof layer.Visible !== 'undefined') layer.Visible = visible;
      appliedCount++;
      return true;
    }
    if (kind === 'color' || kind === 'stroke') {
      const rgb = parseHexRgb(val);
      if (!rgb) {
        warnings.push('无效色值: ' + key + '=' + String(val));
        return false;
      }
      if (shape) {
        try {
          if (kind === 'color' && shape.Fill && shape.Fill.UniformColor) {
            shape.Fill.UniformColor.RGBAssign(rgb.r, rgb.g, rgb.b);
            appliedCount++;
            return true;
          }
          if (kind === 'stroke' && shape.Outline && shape.Outline.Color) {
            shape.Outline.Color.RGBAssign(rgb.r, rgb.g, rgb.b);
            appliedCount++;
            return true;
          }
        } catch (err) {
          warnings.push('应用颜色失败: ' + key + ' (' + err + ')');
        }
      }
      return false;
    }
    if (kind === 'image') {
      const imgPath = String(val || '').trim();
      if (!imgPath || !shape || !layer || typeof layer.Import !== 'function') return false;
      try {
        const left = shape.LeftX || 0;
        const top = shape.TopY || 0;
        const w = shape.SizeWidth || 0;
        const h = shape.SizeHeight || 0;
        layer.Import(imgPath);
        const imported = layer.Shapes && layer.Shapes.Count ? layer.Shapes.Item(1) : null;
        if (imported && w > 0 && h > 0) {
          const iw = imported.SizeWidth || w;
          const ih = imported.SizeHeight || h;
          const scale = Math.min(w / iw, h / ih);
          const nw = iw * scale;
          const nh = ih * scale;
          imported.SetSize(nw, nh);
          imported.LeftX = left + (w - nw) / 2;
          imported.TopY = top - (h - nh) / 2;
          if (typeof shape.Delete === 'function') shape.Delete();
        }
        appliedCount++;
        return true;
      } catch (err) {
        warnings.push('替换图片失败: ' + key + ' (' + err + ')');
      }
      return false;
    }
    return false;
  }

  function applyMustacheText(shape) {
    if (!shape || !shape.Text || !shape.Text.Story || !shape.Text.Story.Text) return;
    const orig = String(shape.Text.Story.Text);
    let changed = false;
    const next = orig.replace(/\{\{\s*([^}]+?)\s*\}\}/g, function(full, rawKey) {
      const k = String(rawKey).trim();
      if (Object.prototype.hasOwnProperty.call(values, k)) {
        changed = true;
        return String(values[k] == null ? '' : values[k]);
      }
      return full;
    });
    if (changed) {
      shape.Text.Story.Text = next;
      appliedCount++;
    }
  }

  let scaleFactor = 1;
  if (targetWidthMm > 0 && targetHeightMm > 0 && fitToA3) {
    scaleFactor = Math.min(1, 390 / targetWidthMm, 267 / targetHeightMm);
  }

  const pageCount = doc.Pages && doc.Pages.Count ? doc.Pages.Count : 0;
  for (let i = 1; i <= pageCount; i++) {
    const p = doc.Pages.Item(i);
    const layerCount = p.Layers && p.Layers.Count ? p.Layers.Count : 0;
    for (let j = 1; j <= layerCount; j++) {
      const l = p.Layers.Item(j);
      const lm = /^@(toggle|size|frame):(.+)$/i.exec(String(l.Name || '').trim());
      if (lm && lm[1].toLowerCase() === 'toggle') {
        applyPrefix('toggle', lm[2].trim(), l, null);
      }
      const shapeCount = l.Shapes && l.Shapes.Count ? l.Shapes.Count : 0;
      for (let k = shapeCount; k >= 1; k--) {
        const s = l.Shapes.Item(k);
        const sm = /^@(text|image|color|stroke|toggle|size|frame):(.+)$/i.exec(String(s.Name || '').trim());
        if (sm) {
          const kind = sm[1].toLowerCase();
          const key = sm[2].trim();
          if ((kind === 'size' || kind === 'frame') && targetWidthMm > 0 && targetHeightMm > 0) {
            try {
              if (typeof s.SetSize === 'function') {
                s.SetSize(targetWidthMm * scaleFactor, targetHeightMm * scaleFactor);
                appliedCount++;
              }
            } catch (err) {
              warnings.push('调整参考框失败: ' + key + ' (' + err + ')');
            }
          } else {
            applyPrefix(kind, key, l, s);
          }
        }
        applyMustacheText(s);
      }
    }
  }

  return JSON.stringify({
    ok: true,
    appliedCount: appliedCount,
    scaleFactor: scaleFactor,
    warnings: warnings
  });
})();
"#;

pub const SCRIPT_SCAFFOLD_BLANK_CDR: &str = r#"
(function() {
  const params = typeof __FILELANE_PARAMS__ !== 'undefined' ? __FILELANE_PARAMS__ : {};
  const title = String(params.title || '未命名物料');
  const groupName = String(params.groupName || '默认分组');
  const widthMm = Math.max(10, Number(params.widthMm || 210));
  const heightMm = Math.max(10, Number(params.heightMm || 297));
  const fitToA3 = params.fitToA3 !== false;
  const palette = Array.isArray(params.paletteColors) ? params.paletteColors : ['#1d4ed8', '#f59e0b', '#111827'];
  const doc = typeof ActiveDocument !== 'undefined' ? ActiveDocument : null;
  if (!doc || !doc.ActivePage) return JSON.stringify({ ok: false, error: 'No active page' });

  const scale = fitToA3 ? Math.min(1, 390 / widthMm, 267 / heightMm) : 1;
  const drawW = widthMm * scale;
  const drawH = heightMm * scale;
  const layer = doc.ActivePage.CreateLayer ? doc.ActivePage.CreateLayer(groupName) : doc.ActiveLayer;

  if (layer && typeof layer.CreateRectangle === 'function') {
    const rect = layer.CreateRectangle(0, drawH, drawW, 0);
    if (rect) rect.Name = '@frame:画幅';
  }
  if (layer && typeof layer.CreateArtisticText === 'function') {
    const label = title + ' (' + widthMm + 'x' + heightMm + 'mm' + (scale < 1 ? ', 缩放' + Math.round(scale * 100) + '%' : '') + ')';
    const txt = layer.CreateArtisticText(0, drawH + 8, label);
    if (txt) txt.Name = '@text:主标题';
  }
  for (let i = 0; i < Math.min(palette.length, 6); i++) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(palette[i] || '').trim());
    if (m && layer && typeof layer.CreateRectangle === 'function') {
      const chip = layer.CreateRectangle(i * 14, -6, i * 14 + 12, -16);
      if (chip && chip.Fill && chip.Fill.UniformColor) {
        const n = parseInt(m[1], 16);
        chip.Fill.UniformColor.RGBAssign((n >> 16) & 255, (n >> 8) & 255, n & 255);
      }
    }
  }
  return JSON.stringify({ ok: true, drawWidthMm: drawW, drawHeightMm: drawH, scaleFactor: scale });
})();
"#;

pub fn resolve_builtin_script(template_id: &str) -> Option<&'static str> {
    match template_id {
        "ping-check" => Some(SCRIPT_PING_CHECK),
        "inspect-document" => Some(SCRIPT_INSPECT_DOCUMENT),
        "scan-template-slots" => Some(SCRIPT_SCAN_TEMPLATE_SLOTS),
        "apply-template-row" => Some(SCRIPT_APPLY_TEMPLATE_ROW),
        "scaffold-blank-cdr" => Some(SCRIPT_SCAFFOLD_BLANK_CDR),
        _ => None,
    }
}

/// Safely prepend serialized JSON parameters as `const __FILELANE_PARAMS__ = ...;`
/// so user values are never string-interpolated directly into JavaScript code.
pub fn build_script_with_params(template: &str, params: &Value) -> Result<String, String> {
    let serialized = serde_json::to_string(params)
        .map_err(|err| format!("Failed to serialize script params: {err}"))?;
    Ok(format!(
        "const __FILELANE_PARAMS__ = {serialized};\n{template}"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn injects_json_params_safely() {
        let script = build_script_with_params(
            "return __FILELANE_PARAMS__.title;",
            &json!({ "title": "引号\"与换行\n测试" }),
        )
        .unwrap();
        assert!(script.starts_with("const __FILELANE_PARAMS__ = "));
        assert!(script.contains("\\\""));
        assert!(script.contains("\\n"));
        assert!(script.ends_with("return __FILELANE_PARAMS__.title;"));
    }

    #[test]
    fn resolves_known_builtin_scripts() {
        assert!(resolve_builtin_script("ping-check").is_some());
        assert!(resolve_builtin_script("inspect-document").is_some());
        assert!(resolve_builtin_script("scan-template-slots").is_some());
        assert!(resolve_builtin_script("apply-template-row").is_some());
        assert!(resolve_builtin_script("scaffold-blank-cdr").is_some());
        assert!(resolve_builtin_script("unknown").is_none());
    }
}
