//! Bounded orthographic previews for local OBJ and binary STL files.
use std::io::Read;
use std::path::Path;

use base64::Engine as _;
use image::{ImageEncoder, RgbImage};

const MAX_BYTES: u64 = 8 * 1024 * 1024;
const MAX_VERTICES: usize = 60_000;
const MAX_TRIANGLES: usize = 20_000;
const SIZE: usize = 512;
const MAX_PIXEL_TESTS: usize = 8_000_000;

type Point = [f64; 3];
type Triangle = [usize; 3];

#[derive(Default)]
struct Mesh {
    points: Vec<Point>,
    triangles: Vec<Triangle>,
}

fn valid(p: &Point) -> bool {
    p.iter().all(|v| v.is_finite() && v.abs() <= 1.0e12)
}

fn parse_obj(bytes: &[u8]) -> Option<Mesh> {
    let text = std::str::from_utf8(bytes).ok()?;
    let mut mesh = Mesh::default();
    for line in text.lines() {
        let mut parts = line.split('#').next()?.split_whitespace();
        match parts.next() {
            Some("v") => {
                if mesh.points.len() >= MAX_VERTICES {
                    return None;
                }
                let point = [
                    parts.next()?.parse().ok()?,
                    parts.next()?.parse().ok()?,
                    parts.next()?.parse().ok()?,
                ];
                if !valid(&point) {
                    return None;
                }
                mesh.points.push(point);
            }
            Some("f") => {
                let mut face = Vec::new();
                for part in parts {
                    if face.len() >= 64 {
                        return None;
                    }
                    let index: i64 = part.split('/').next()?.parse().ok()?;
                    let len = i64::try_from(mesh.points.len()).ok()?;
                    let resolved = if index > 0 {
                        index - 1
                    } else if index < 0 {
                        len + index
                    } else {
                        return None;
                    };
                    if resolved < 0 || resolved >= len {
                        return None;
                    }
                    face.push(resolved as usize);
                }
                if face.len() < 3 {
                    return None;
                }
                for i in 1..face.len() - 1 {
                    if mesh.triangles.len() >= MAX_TRIANGLES {
                        return None;
                    }
                    mesh.triangles.push([face[0], face[i], face[i + 1]]);
                }
            }
            _ => {}
        }
    }
    if mesh.points.is_empty() {
        None
    } else {
        Some(mesh)
    }
}

fn parse_stl(bytes: &[u8]) -> Option<Mesh> {
    if bytes.len() < 84 {
        return None;
    }
    let count = u32::from_le_bytes(bytes[80..84].try_into().ok()?) as usize;
    if count == 0 || count > MAX_TRIANGLES || 84 + count * 50 != bytes.len() {
        return None;
    }
    let mut mesh = Mesh::default();
    for record in bytes[84..].chunks_exact(50) {
        let start = mesh.points.len();
        for vertex in 0..3 {
            let mut point = [0.0; 3];
            for axis in 0..3 {
                let offset = 12 + vertex * 12 + axis * 4;
                point[axis] =
                    f32::from_le_bytes(record[offset..offset + 4].try_into().ok()?) as f64;
            }
            if !valid(&point) {
                return None;
            }
            mesh.points.push(point);
        }
        mesh.triangles.push([start, start + 1, start + 2]);
    }
    Some(mesh)
}

fn normalize(mesh: &mut Mesh) -> Option<()> {
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for p in &mesh.points {
        for axis in 0..3 {
            min[axis] = min[axis].min(p[axis]);
            max[axis] = max[axis].max(p[axis]);
        }
    }
    let scale = (0..3).map(|i| max[i] - min[i]).fold(0.0_f64, f64::max);
    if !scale.is_finite() || scale <= 0.0 {
        return None;
    }
    for p in &mut mesh.points {
        for axis in 0..3 {
            p[axis] = (p[axis] - (min[axis] + max[axis]) * 0.5) / scale;
        }
    }
    Some(())
}

fn project(p: Point, yaw: f64, pitch: f64) -> Point {
    let (sy, cy) = yaw.sin_cos();
    let (sp, cp) = pitch.sin_cos();
    let x = cy * p[0] + sy * p[2];
    let z = -sy * p[0] + cy * p[2];
    let y = cp * p[1] - sp * z;
    let depth = sp * p[1] + cp * z;
    let scale = SIZE as f64 * 0.68;
    [
        SIZE as f64 * 0.5 + x * scale,
        SIZE as f64 * 0.5 - y * scale,
        depth,
    ]
}

fn edge(a: Point, b: Point, x: f64, y: f64) -> f64 {
    (x - a[0]) * (b[1] - a[1]) - (y - a[1]) * (b[0] - a[0])
}

fn render(mesh: &Mesh, yaw: f64, pitch: f64) -> Option<String> {
    let points: Vec<Point> = mesh
        .points
        .iter()
        .map(|p| project(*p, yaw, pitch))
        .collect();
    let mut pixels = RgbImage::from_pixel(SIZE as u32, SIZE as u32, image::Rgb([239, 241, 244]));
    let mut depth = vec![f64::NEG_INFINITY; SIZE * SIZE];
    let mut tests = 0usize;
    let mut use_points = mesh.triangles.is_empty();
    if !use_points {
        for tri in &mesh.triangles {
            let [a, b, c] = [points[tri[0]], points[tri[1]], points[tri[2]]];
            let area = edge(a, b, c[0], c[1]);
            if area.abs() < 1e-8 {
                continue;
            }
            let x0 = a[0]
                .min(b[0])
                .min(c[0])
                .floor()
                .clamp(0.0, (SIZE - 1) as f64) as usize;
            let x1 = a[0]
                .max(b[0])
                .max(c[0])
                .ceil()
                .clamp(0.0, (SIZE - 1) as f64) as usize;
            let y0 = a[1]
                .min(b[1])
                .min(c[1])
                .floor()
                .clamp(0.0, (SIZE - 1) as f64) as usize;
            let y1 = a[1]
                .max(b[1])
                .max(c[1])
                .ceil()
                .clamp(0.0, (SIZE - 1) as f64) as usize;
            tests += (x1 - x0 + 1) * (y1 - y0 + 1);
            if tests > MAX_PIXEL_TESTS {
                use_points = true;
                break;
            }
            let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
            let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            let normal = [
                ab[1] * ac[2] - ab[2] * ac[1],
                ab[2] * ac[0] - ab[0] * ac[2],
                ab[0] * ac[1] - ab[1] * ac[0],
            ];
            let length = normal.iter().map(|v| v * v).sum::<f64>().sqrt();
            let light = if length > 0.0 {
                (normal[0] * 0.25 - normal[1] * 0.35 + normal[2] * 0.90).abs() / length
            } else {
                0.0
            };
            let shade = (70.0 + 155.0 * light.clamp(0.0, 1.0)) as u8;
            for y in y0..=y1 {
                for x in x0..=x1 {
                    let px = x as f64 + 0.5;
                    let py = y as f64 + 0.5;
                    let wa = edge(b, c, px, py) / area;
                    let wb = edge(c, a, px, py) / area;
                    let wc = 1.0 - wa - wb;
                    if wa < 0.0 || wb < 0.0 || wc < 0.0 {
                        continue;
                    }
                    let z = wa * a[2] + wb * b[2] + wc * c[2];
                    let i = y * SIZE + x;
                    if z > depth[i] {
                        depth[i] = z;
                        pixels.put_pixel(
                            x as u32,
                            y as u32,
                            image::Rgb([shade.saturating_sub(12), shade, shade.saturating_add(12)]),
                        );
                    }
                }
            }
        }
    }
    if use_points {
        pixels = RgbImage::from_pixel(SIZE as u32, SIZE as u32, image::Rgb([239, 241, 244]));
        depth.fill(f64::NEG_INFINITY);
        for p in points {
            let x = p[0] as i32;
            let y = p[1] as i32;
            for dy in -1..=1 {
                for dx in -1..=1 {
                    let (xx, yy) = (x + dx, y + dy);
                    if xx < 0 || yy < 0 || xx >= SIZE as i32 || yy >= SIZE as i32 {
                        continue;
                    }
                    let i = yy as usize * SIZE + xx as usize;
                    if p[2] > depth[i] {
                        depth[i] = p[2];
                        pixels.put_pixel(xx as u32, yy as u32, image::Rgb([90, 120, 145]));
                    }
                }
            }
        }
    }
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 85)
        .write_image(
            pixels.as_raw(),
            SIZE as u32,
            SIZE as u32,
            image::ExtendedColorType::Rgb8,
        )
        .ok()?;
    Some(base64::engine::general_purpose::STANDARD.encode(jpeg))
}

pub(super) fn previews(path: &Path, ext: &str) -> Vec<(String, String)> {
    let result = (|| -> Option<Vec<(String, String)>> {
        let file = std::fs::File::open(path).ok()?;
        let metadata = file.metadata().ok()?;
        if !metadata.is_file() || metadata.len() > MAX_BYTES {
            return None;
        }
        let mut bytes = Vec::new();
        file.take(MAX_BYTES + 1).read_to_end(&mut bytes).ok()?;
        if bytes.len() as u64 > MAX_BYTES {
            return None;
        }
        let mut mesh = match ext {
            "obj" => parse_obj(&bytes)?,
            "stl" => parse_stl(&bytes)?,
            _ => return None,
        };
        normalize(&mut mesh)?;
        let views = [
            ("正视图", 0.0, 0.0),
            ("侧视图", std::f64::consts::FRAC_PI_2, 0.0),
            ("斜视图", std::f64::consts::FRAC_PI_4, 0.5),
        ];
        views
            .into_iter()
            .map(|(label, yaw, pitch)| Some((label.to_string(), render(&mesh, yaw, pitch)?)))
            .collect()
    })();
    result.unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn obj_handles_relative_indices_and_rejects_invalid_geometry() {
        let mesh = parse_obj(b"v 0 0 0\nv 1 0 0\nv 0 1 0\nf -3 -2 -1\n").unwrap();
        assert_eq!(mesh.triangles, vec![[0, 1, 2]]);
        assert!(parse_obj(b"v NaN 0 0").is_none());
        assert!(parse_obj(b"v 0 0 0\nf 1 2 3").is_none());
    }

    #[test]
    fn binary_stl_checks_length_and_renders() {
        let mut bytes = vec![0u8; 134];
        bytes[80..84].copy_from_slice(&1u32.to_le_bytes());
        bytes[108..112].copy_from_slice(&1.0f32.to_le_bytes());
        bytes[124..128].copy_from_slice(&1.0f32.to_le_bytes());
        let mut mesh = parse_stl(&bytes).unwrap();
        normalize(&mut mesh).unwrap();
        let encoded = render(&mesh, 0.0, 0.0).unwrap();
        let jpeg = base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .unwrap();
        assert!(jpeg.starts_with(&[0xff, 0xd8, 0xff]));
        bytes.pop();
        assert!(parse_stl(&bytes).is_none());
    }
}
