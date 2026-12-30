use super::{BTreeMap, Value, fill, json};
use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Grid {
    pub columns: usize,
    pub gap_x: f64,
    pub gap_y: f64,
    pub margin: f64,
}

type Matrix = [f64; 6];
const IDENTITY: Matrix = [1., 0., 0., 1., 0., 0.];
fn matrix(s: &Value) -> Matrix {
    serde_json::from_value(s["transform"].clone()).unwrap_or(IDENTITY)
}

fn measure(s: &Value, parent: Matrix, bounds: &mut [f64; 4], named: &mut Option<[f64; 4]>) {
    if s["visible"] == false || s["kind"]["type"] == "text" {
        return;
    }
    let [a, b, c, d, x, y] = parent;
    let [e, f, g, h, u, v] = matrix(s);
    let t = [
        a * e + c * f,
        b * e + d * f,
        a * g + c * h,
        b * g + d * h,
        a * u + c * v + x,
        b * u + d * v + y,
    ];
    let [a, b, c, d, x, y] = t;
    let r = &s["kind"]["rect"];
    if let (Some(x0), Some(y0), Some(x1), Some(y1)) = (
        r["x0"].as_f64(),
        r["y0"].as_f64(),
        r["x1"].as_f64(),
        r["y1"].as_f64(),
    ) {
        let mut rc = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        for (i, j) in [(x0, y0), (x1, y0), (x1, y1), (x0, y1)] {
            let (px, py) = (a * i + c * j + x, b * i + d * j + y);
            rc = [rc[0].min(px), rc[1].min(py), rc[2].max(px), rc[3].max(py)];
        }
        if matches!(s["name"].as_str(), Some("LF_A3_FRAME" | "LF_BATCH_FRAME")) {
            *named = Some(rc);
        }
        for k in 0..2 {
            bounds[k] = bounds[k].min(rc[k]);
            bounds[k + 2] = bounds[k + 2].max(rc[k + 2]);
        }
    }
    for child in s["kind"]["children"].as_array().into_iter().flatten() {
        measure(child, t, bounds, named)
    }
}

fn identify(s: &mut Value, next: &mut u64) -> Result<(), String> {
    *next = next.checked_add(1).ok_or("模板对象编号超限")?;
    s["id"] = json!(next);
    if s.get("uid").is_some() {
        s["uid"] = json!(uuid::Uuid::new_v4().simple().to_string())
    }
    for child in s["kind"].get_mut("children").and_then(Value::as_array_mut).into_iter().flatten() {
        identify(child, next)?
    }
    Ok(())
}

pub(super) fn arrange(
    doc: &mut Value,
    grid: &Grid,
    records: &[BTreeMap<String, Value>],
    blobs: &mut Value,
) -> Result<(), String> {
    let n = records.len();
    if !(1..=5000).contains(&n)
        || grid.columns == 0
        || [grid.gap_x, grid.gap_y, grid.margin]
            .iter()
            .any(|v| !(0.0..=10000.).contains(v))
    {
        return Err("请检查拼版列数、边距和间距，最多支持 5000 项".into());
    }
    let mut next = doc["ids"]["next"].as_u64().unwrap_or(1);
    let page = &mut doc["pages"][0];
    next = next
        .max(page["id"].as_u64().unwrap_or(1))
        .max(page["layers"][0]["id"].as_u64().unwrap_or(1));
    let source = page["layers"][0]["shapes"][0].take();
    let mut bounds = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    let mut named = None;
    measure(&source, IDENTITY, &mut bounds, &mut named);
    let [x, y, right, top] = named.unwrap_or(bounds);
    let (w, h) = (right - x, top - y);
    if !(w > 0. && h > 0. && w.is_finite() && h.is_finite()) {
        return Err("拼版样式组中需要成品矩形框，可命名为 LF_BATCH_FRAME".into());
    }
    let cols = grid.columns.min(n);
    let rows = n.div_ceil(cols);
    let width = grid.margin * 2. + cols as f64 * w + (cols - 1) as f64 * grid.gap_x;
    let height = grid.margin * 2. + rows as f64 * h + (rows - 1) as f64 * grid.gap_y;
    let mut shapes = Vec::with_capacity(n);
    let mut images = super::ImageSlots::new();
    for (i, values) in records.iter().enumerate() {
        let mut shape = source.clone();
        identify(&mut shape, &mut next)?;
        let mut t = matrix(&shape);
        t[4] += grid.margin + (i % cols) as f64 * (w + grid.gap_x) - x;
        t[5] += grid.margin + (rows - 1 - i / cols) as f64 * (h + grid.gap_y) - y;
        shape["transform"] = json!(t);
        shape["name"] = json!(format!(
            "{} · 行 {}",
            source["name"].as_str().unwrap_or_default(),
            i + 1
        ));
        fill(std::slice::from_mut(&mut shape), values, blobs, &mut images)
            .map_err(|e| format!("第 {} 项：{e}", i + 1))?;
        shapes.push(shape);
    }
    page["size"] = json!({"width":width,"height":height});
    page["guides"] = json!([]);
    page["layers"][0]["shapes"] = Value::Array(shapes);
    page["layers"][0]["locked"] = json!(false);
    page["layers"][0]["visible"] = json!(true);
    doc["ids"]["next"] = json!(next);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rotated_frame_and_partial_row() {
        let mut doc = json!({"pages":[{"layers":[{"shapes":[{"name":"TPL_A","transform":[0,1,-1,0,15,8],"kind":{"type":"group","children":[{"kind":{"type":"rect","rect":{"x0":0,"y0":0,"x1":30,"y1":10}}}]}}]}]}]});
        let mut grid = Grid {
            columns: 2,
            gap_x: 3.,
            gap_y: 4.,
            margin: 1.,
        };
        let records = vec![BTreeMap::new(); 3];
        arrange(&mut doc, &grid, &records, &mut json!([])).unwrap();
        let page = &doc["pages"][0];
        assert_eq!(page["size"], json!({"width":25.0,"height":66.0}));
        let shapes = &page["layers"][0]["shapes"];
        assert_ne!(shapes[0]["id"], shapes[1]["id"]);
        assert_eq!(shapes[2]["transform"][5], 1.0);
        grid.columns = 0;
        assert!(arrange(&mut doc, &grid, &records, &mut json!([])).is_err());
    }
}
