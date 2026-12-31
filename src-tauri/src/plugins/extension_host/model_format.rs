//! FLMESH02 is only validated numeric geometry and bounded RGBA texels.
//! No paths, URIs, JSON, compression, shaders, scripts or arbitrary format readers in the host.
use super::model::MAX_TRIANGLES;
use super::package::R;

pub const MAGIC: &[u8; 8] = b"FLMESH02";
pub const MAX_BYTES: u64 = 64 << 20;
const MAX_MATERIALS: u32 = 128;
const MAX_TEXTURES: u32 = 32;
const MAX_DIM: u32 = 2048;
const MAX_TEXTURE_BYTES: u64 = 32 << 20;
const HEADER: usize = 24;
const MATERIAL_SIZE: usize = 24;
const VERTEX_SIZE: usize = 36;

fn uint(data: &[u8], start: usize) -> R<u32> {
    data.get(start..start + 4)
        .and_then(|b| <[u8; 4]>::try_from(b).ok())
        .map(u32::from_le_bytes)
        .ok_or_else(|| "三维模型数据被截断".into())
}
fn number(data: &[u8], start: usize) -> R<f32> {
    Ok(f32::from_bits(uint(data, start)?))
}
fn in_range(n: f32, min: f32, max: f32) -> bool {
    n.is_finite() && (min..=max).contains(&n)
}
fn invalid() -> String {
    "扩展纹理网格格式不合法或超出尺寸限制".into()
}
pub fn validate(data: &[u8]) -> R<u32> {
    if data.len() < HEADER
        || data.len() as u64 > MAX_BYTES
        || data.get(..8) != Some(MAGIC.as_slice())
    {
        return Err(invalid());
    }
    let triangles = uint(data, 8)?;
    let materials = uint(data, 12)?;
    let textures = uint(data, 16)?;
    if !(1..=MAX_TRIANGLES).contains(&triangles)
        || !(1..=MAX_MATERIALS).contains(&materials)
        || textures > MAX_TEXTURES
        || uint(data, 20)? != 0
    {
        return Err(invalid());
    }
    let attrs_start = HEADER + materials as usize * MATERIAL_SIZE;
    let textures_start = attrs_start + triangles as usize * 3 * VERTEX_SIZE;
    if textures_start > data.len() {
        return Err(invalid());
    }
    // Material runs partition the entire geometry. The WebView needs at most 128 draw calls.
    let mut next_triangle = 0u32;
    for m in data[HEADER..attrs_start].chunks_exact(MATERIAL_SIZE) {
        let first = uint(m, 0)?;
        let count = uint(m, 4)?;
        let texture = uint(m, 8)?;
        if first != next_triangle
            || count == 0
            || (texture != u32::MAX && texture >= textures)
            || !in_range(number(m, 12)?, 0., 1.)
            || !in_range(number(m, 16)?, 0., 1.)
            || m[23] != 255
        {
            return Err(invalid());
        }
        next_triangle = next_triangle
            .checked_add(count)
            .filter(|n| *n <= triangles)
            .ok_or_else(invalid)?;
    }
    if next_triangle != triangles {
        return Err(invalid());
    }
    for v in data[attrs_start..textures_start].chunks_exact(VERTEX_SIZE) {
        let mut values = [0.0f32; 6];
        for (i, value) in values.iter_mut().enumerate() {
            *value = number(v, i * 4)?;
            if !in_range(*value, -1., 1.) {
                return Err(invalid());
            }
        }
        let len = values[3] * values[3] + values[4] * values[4] + values[5] * values[5];
        if !(0.81..=1.21).contains(&len)
            || !in_range(number(v, 24)?, -8192., 8192.)
            || !in_range(number(v, 28)?, -8192., 8192.)
            || v[35] != 255
        {
            return Err(invalid());
        }
    }
    let mut cursor = textures_start;
    let mut bytes = 0u64;
    for _ in 0..textures {
        // Pixel payload is always raw RGBA; no decoding bomb.
        if data.len() - cursor < 8 {
            return Err(invalid());
        }
        let w = uint(data, cursor)?;
        let h = uint(data, cursor + 4)?;
        if !(1..=MAX_DIM).contains(&w) || !(1..=MAX_DIM).contains(&h) {
            return Err(invalid());
        }
        let n = w as u64 * h as u64 * 4;
        bytes = bytes
            .checked_add(n)
            .filter(|n| *n <= MAX_TEXTURE_BYTES)
            .ok_or_else(invalid)?;
        cursor = cursor
            .checked_add(8 + n as usize)
            .filter(|i| *i <= data.len())
            .ok_or_else(invalid)?;
    }
    if cursor != data.len() {
        return Err(invalid());
    }
    Ok(triangles)
}
#[cfg(test)]
mod tests {
    use super::*;
    pub(super) fn fixture() -> Vec<u8> {
        let mut data = b"FLMESH02".to_vec();
        for n in [1u32, 1, 1, 0, 0, 1, 0] {
            data.extend(n.to_le_bytes());
        }
        for n in [0.4f32, 0.7] {
            data.extend(n.to_le_bytes());
        }
        data.extend([255, 215, 120, 255]);
        for (p, uv) in [
            ([-1f32, 0., 0.], [0f32, 0.]),
            ([1., 0., 0.], [1., 0.]),
            ([0., 1., 0.], [0.5, 1.]),
        ] {
            for n in p.into_iter().chain([0., 0., 1.]).chain(uv) {
                data.extend(n.to_le_bytes());
            }
            data.extend([255; 4]);
        }
        data.extend(2u32.to_le_bytes());
        data.extend(1u32.to_le_bytes());
        data.extend([255, 255, 0, 255, 0, 0, 255, 255]);
        data
    }
    #[test]
    fn exact_material_and_texture_limits() {
        let f = fixture();
        assert_eq!(validate(&f).unwrap(), 1);
        assert_eq!(super::super::model::validate_protocol(&f, 4).unwrap(), 1);
        assert!(super::super::model::validate_protocol(&f, 3).is_err());
        let change = |off: usize, n: u32| {
            let mut b = f.clone();
            b[off..off + 4].copy_from_slice(&n.to_le_bytes());
            assert!(validate(&b).is_err(), "offset {off}");
        };
        for (at, n) in [
            (8, 0),
            (8, 250001),
            (12, 0),
            (12, 129),
            (16, 33),
            (20, 1),
            (24, 1),
            (28, 0),
            (28, u32::MAX),
            (32, 1),
            (36, f32::NAN.to_bits()),
            (40, 1.1f32.to_bits()),
            (48, 2.0f32.to_bits()),
            (60, f32::INFINITY.to_bits()),
            (72, 8200f32.to_bits()),
            (156, 2049),
            (160, 0),
        ] {
            change(at, n);
        }
        for at in [47, 83] {
            let mut b = f.clone();
            b[at] = 0;
            assert!(validate(&b).is_err());
        }
        let mut b = f.clone();
        b.push(0);
        assert!(validate(&b).is_err());
        assert!(validate(&f[..f.len() - 1]).is_err());
        assert!(validate(&f[..HEADER - 1]).is_err());
    }
    #[test]
    fn disallows_total_texture_bytes_over_32_mib() {
        let mut f = fixture();
        f.truncate(156);
        f[16..20].copy_from_slice(&3u32.to_le_bytes());
        for _ in 0..3 {
            f.extend(2048u32.to_le_bytes());
            f.extend(2048u32.to_le_bytes());
            f.resize(f.len() + 2048 * 2048 * 4, 255);
        }
        assert!(validate(&f).is_err());
    }
}
