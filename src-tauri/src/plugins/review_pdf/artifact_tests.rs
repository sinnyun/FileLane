use crate::shared::protocol::commands;
use image::{ImageBuffer, Rgb};
use serde_json::json;
use std::fs;

#[tokio::test]
async fn review_export_counts_actual_pages_preserves_sources_and_publishes_unique_versions() {
    let root = tempfile::tempdir().unwrap();
    let out = root.path().join("out");
    fs::create_dir(&out).unwrap();
    let a = root.path().join("first.png");
    let b = root.path().join("second.png");
    let missing = root.path().join("missing.png");
    ImageBuffer::from_fn(40, 30, |x, y| Rgb([x as u8, y as u8, 5]))
        .save(&a)
        .unwrap();
    ImageBuffer::from_fn(30, 45, |x, y| Rgb([7, x as u8, y as u8]))
        .save(&b)
        .unwrap();
    let originals = [fs::read(&a).unwrap(), fs::read(&b).unwrap()];
    let previous = out.join("实际审阅_v1.pdf");
    fs::write(&previous, b"old output").unwrap();

    let kernel =
        crate::build_headless_kernel(root.path().join("cache"), root.path().join("config"))
            .await
            .unwrap();
    let request = json!({
        "outputDir": out, "baseName": "实际审阅", "orientation": "portrait", "maxSizeMb": 19,
        "pages": [{"path": a},{"path": missing},{"path": b}], "autoVersion": true
    });
    let (one, two) = tokio::join!(
        kernel
            .bridge()
            .invoke(commands::REVIEW_EXPORT_PDF, request.clone()),
        kernel.bridge().invoke(commands::REVIEW_EXPORT_PDF, request)
    );
    let mut versions = Vec::new();
    for result in [one.unwrap(), two.unwrap()] {
        versions.push(result["version"].as_u64().unwrap());
        assert_eq!(result["pageCount"], 2);
        assert!(
            result["warnings"]
                .as_array()
                .unwrap()
                .iter()
                .any(|w| w.as_str().unwrap().contains("missing.png"))
        );
        let pdf = fs::read(result["outputPath"].as_str().unwrap()).unwrap();
        assert!(pdf.starts_with(b"%PDF-1.4"));
        assert!(pdf.ends_with(b"%%EOF\n"));
        assert!(String::from_utf8_lossy(&pdf).contains("/Count 2"));
        assert_eq!(pdf.len() as u64, result["sizeBytes"].as_u64().unwrap());
    }
    versions.sort_unstable();
    assert_eq!(versions, vec![2, 3]);
    assert_eq!(fs::read(&a).unwrap(), originals[0]);
    assert_eq!(fs::read(&b).unwrap(), originals[1]);
    assert_eq!(fs::read(previous).unwrap(), b"old output");

    let before = fs::read_dir(&out).unwrap().count();
    let no_pages = kernel
        .bridge()
        .invoke(
            commands::REVIEW_EXPORT_PDF,
            json!({
                "outputDir": out, "baseName": "空", "pages":[{"path":missing}], "autoVersion":true
            }),
        )
        .await;
    assert!(no_pages.is_err());
    assert_eq!(fs::read_dir(&out).unwrap().count(), before);
    kernel.shutdown().await;
}

#[tokio::test]
async fn review_export_retains_best_effort_pdf_and_warns_when_target_unachievable() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("noise.png");
    let mut state = 0x1598b723u32;
    let img: ImageBuffer<Rgb<u8>, Vec<u8>> = ImageBuffer::from_fn(768, 768, |_, _| {
        // Deterministic incompressible synthetic pages, no user data.
        let mut bytes = [0; 3];
        for item in &mut bytes {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            *item = (state >> 16) as u8;
        }
        Rgb(bytes)
    });
    img.save(&path).unwrap();
    let before = fs::read(&path).unwrap();
    let out = root.path().join("out");
    let kernel =
        crate::build_headless_kernel(root.path().join("cache"), root.path().join("config"))
            .await
            .unwrap();
    let result = kernel
        .bridge()
        .invoke(
            commands::REVIEW_EXPORT_PDF,
            json!({
                "outputDir":out,"baseName":"超目标","orientation":"landscape","maxSizeMb":0.5,
                "pages":(0..5).map(|_| json!({"path":path})).collect::<Vec<_>>()
            }),
        )
        .await
        .unwrap();
    assert_eq!(result["pageCount"], 5);
    assert!(result["sizeBytes"].as_u64().unwrap() > 512 * 1024);
    assert!(
        result["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| w.as_str().unwrap().contains("超过目标"))
    );
    let actual = fs::read(result["outputPath"].as_str().unwrap()).unwrap();
    assert_eq!(actual.len() as u64, result["sizeBytes"].as_u64().unwrap());
    assert!(actual.starts_with(b"%PDF-1.4"));
    assert_eq!(fs::read(path).unwrap(), before);
    kernel.shutdown().await;
}
