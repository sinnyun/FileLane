//! Fixed, synthetic corpus. No user files or production metadata are used.
use super::super::{AiIndexManager, lmstudio, storage::err, taxonomy};
use crate::core::{EventBus, services::AssetMediaRegistry};
use crate::plugins::asset_vault::{
    db::{VaultDb, refresh_fts_for_entry},
    session::VaultManager,
    thumbs::ThumbEngine,
};
use crate::shared::protocol::AssetAiConfig;
use image::{DynamicImage, Rgb, RgbImage};
use rusqlite::params;
use serde_json::json;
use std::{io::Cursor, sync::Arc};

pub(super) const IDS: [&str; 4] = ["banner-wide", "banner-regular", "room", "red-poster"];
pub(super) const TITLES: [&str; 4] = [
    "蓝金会议背景飘带",
    "蓝金会议KV01",
    "实木家具 客厅",
    "红色抽象海报",
];
pub(super) const MODEL_IDS: [&str; 3] = ["banner-wide", "room", "red-poster"];
pub(super) const VISION_TERMS: [(&str, &[&str]); 3] = [
    ("蓝色", &["蓝", "blue"]),
    (
        "家具或椅子",
        &["椅", "凳", "家具", "座位", "chair", "stool"],
    ),
    ("红色", &["红", "red"]),
];
pub(super) const TEXT_QUERIES: [(&str, &str); 3] = [
    ("蓝色背景金色飘带的会议主视觉", "banner-wide"),
    ("暖色实木座椅家居设计", "room"),
    ("红色圆形图案极简海报", "red-poster"),
];

pub(super) fn revision(db: &VaultDb, id: &str) -> Result<String, String> {
    db.connection()?
        .query_row("SELECT ai_revision FROM entries WHERE id=?", [id], |r| {
            r.get(0)
        })
        .map_err(err)
}

pub(super) fn policy() -> serde_json::Value {
    json!({"categories":["家居","海报"], "excluded":["金属"], "groups":[
        {"name":"主体","description":"核心特征","limit":1,"minimum":0.88,"terms":["沙发=couch","椅子","桌子"]},
        {"name":"材质","description":"材质","limit":2,"minimum":0.97,"terms":["木质","金属=metal"]},
        {"name":"色彩","description":"主色","limit":1,"minimum":0.7,"terms":["蓝色=blue","红色=red"]}
    ]})
}

pub(super) struct Fixture {
    pub manager: Arc<AiIndexManager>,
    pub db: Arc<VaultDb>,
    _root: tempfile::TempDir,
}
impl Fixture {
    pub fn create(cfg: AssetAiConfig, neutral: bool) -> Result<Self, String> {
        let root = tempfile::tempdir().map_err(|e| e.to_string())?;
        let media = Arc::new(AssetMediaRegistry::new());
        let events = Arc::new(EventBus::new());
        let vaults = Arc::new(VaultManager::new(
            root.path().join("config"),
            media.clone(),
            events.clone(),
        ));
        let path = root.path().join("vault");
        vaults.create_or_open(
            path.to_str().ok_or("无效的临时目录")?,
            Some("AI synthetic self-test"),
        )?;
        let db = vaults.require_active_db()?;
        {
            let mut c = db.connection()?;
            let tx = c.transaction().map_err(err)?;
            tx.execute_batch("INSERT INTO sources(id,mode,kind,name) VALUES('fixture','indexed','watch_folder','synthetic'); INSERT INTO virtual_folders(id,name) VALUES('manual-folder','人工文件夹'),('auto-folder','自动文件夹');").map_err(err)?;
            for (i, id) in IDS.iter().enumerate() {
                // Live model fixture names intentionally do not reveal picture content.
                let title = if neutral {
                    format!("素材{:02}.png", i + 1)
                } else {
                    TITLES[i].to_owned()
                };
                let (w, h) = [(3840, 960), (2520, 1080), (400, 300), (300, 450)][i];
                tx.execute("INSERT INTO entries(id,source_id,storage_mode,kind,title,category,ext,width_px,height_px,aspect_ratio,note,created_at,updated_at) VALUES(?1,'fixture','indexed','asset',?2,'','png',?3,?4,?5,NULL,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",params![id,title,w,h,w as f64/h as f64]).map_err(err)?;
                if !neutral && *id == "room" {
                    tx.execute(
                        "INSERT INTO entry_tags(entry_id,tag) VALUES(?,'手工标签')",
                        [id],
                    )
                    .map_err(err)?;
                    tx.execute(
                        "INSERT INTO entry_folders(entry_id,folder_id) VALUES(?,'manual-folder')",
                        [id],
                    )
                    .map_err(err)?;
                }
                refresh_fts_for_entry(&tx, id)?;
            }
            if neutral {
                tx.execute("DELETE FROM entries WHERE id='banner-regular'", [])
                    .map_err(err)?;
            }
            tx.commit().map_err(err)?;
        }
        db.set_meta(taxonomy::KEY, &policy())?;
        let ai = Arc::new(AiIndexManager::new(
            root.path().join("config"),
            vaults,
            Arc::new(ThumbEngine::new(media)),
            events,
        ));
        let mut cfg = cfg;
        cfg.auto_index = false;
        cfg.auto_index_vault_id = None;
        cfg.auto_start_lm_studio = false;
        // Use an isolated config snapshot and do not persist it, even temporarily.
        *ai.config.lock().map_err(|e| e.to_string())? = cfg;
        Ok(Self {
            manager: ai,
            db,
            _root: root,
        })
    }
}

fn rectangle(img: &mut RgbImage, x: u32, y: u32, w: u32, h: u32, color: Rgb<u8>) {
    for yy in y..(y + h).min(img.height()) {
        for xx in x..(x + w).min(img.width()) {
            img.put_pixel(xx, yy, color);
        }
    }
}

/// Simple original geometric designs, deliberately unlike each other. Rendered in memory.
pub(super) fn image_jpeg(id: &str) -> Result<String, String> {
    let img = match id {
        "banner-wide" => {
            let mut pic = RgbImage::from_pixel(576, 144, Rgb([16, 45, 110]));
            for y in 0..144 {
                for x in 0..576 {
                    let wave = 105.0 + 13.0 * (x as f32 / 80.0).sin();
                    if (y as f32 - wave).abs() < 4.0 || (y as f32 - wave - 12.0).abs() < 2.5 {
                        pic.put_pixel(x, y, Rgb([235, 184, 72]));
                    }
                }
            }
            pic
        }
        "room" => {
            let mut pic = RgbImage::from_pixel(384, 288, Rgb([239, 218, 181]));
            rectangle(&mut pic, 0, 228, 384, 60, Rgb([191, 152, 107]));
            rectangle(&mut pic, 100, 47, 183, 110, Rgb([129, 78, 42]));
            rectangle(&mut pic, 112, 58, 159, 85, Rgb([185, 125, 72]));
            for x in [110, 263] {
                rectangle(&mut pic, x, 157, 14, 87, Rgb([107, 65, 38]));
            }
            rectangle(&mut pic, 96, 154, 192, 31, Rgb([143, 85, 44]));
            pic
        }
        "red-poster" => {
            let mut pic = RgbImage::from_pixel(288, 384, Rgb([250, 240, 225]));
            for y in 0..384 {
                for x in 0..288 {
                    let dx = x as i32 - 144;
                    let dy = y as i32 - 169;
                    if dx * dx + dy * dy < 102 * 102 {
                        pic.put_pixel(x, y, Rgb([205, 40, 51]));
                    }
                }
            }
            rectangle(&mut pic, 70, 304, 148, 8, Rgb([58, 37, 42]));
            pic
        }
        _ => return Err("未知的合成测试素材".into()),
    };
    // No hidden metadata, no user content. Use shared production JPEG preprocessing.
    let mut bytes = Cursor::new(Vec::new());
    DynamicImage::ImageRgb8(img)
        .write_to(&mut bytes, image::ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    lmstudio::webp_to_jpeg_base64(bytes.get_ref())
}
