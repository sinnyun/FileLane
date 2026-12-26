use std::io;
use std::path::Path;

use rarchive::{Archive, Entry, Priority, Sink};

use crate::core::ArchiveStreamProvider;
use crate::shared::domain::ArchiveEntry;

const MAX_ARCHIVE_MEMORY_BYTES: u64 = 128 * 1024 * 1024;
const MAX_PREALLOC_BYTES: u64 = 64 * 1024 * 1024;

/// Normalize archive entry paths to forward-slash separated relative paths.
pub fn normalize_entry_path(raw: &str) -> String {
    raw.replace('\\', "/")
        .trim_start_matches("./")
        .trim_start_matches('/')
        .to_string()
}

fn entry_display_name(entry_path: &str) -> String {
    entry_path
        .rsplit('/')
        .find(|seg| !seg.is_empty())
        .unwrap_or(entry_path)
        .to_string()
}

fn guess_mime_type(path: &str) -> Option<String> {
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())?;

    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        "tif" | "tiff" => "image/tiff",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "txt" | "log" => "text/plain",
        "md" => "text/markdown",
        "json" => "application/json",
        "xml" => "application/xml",
        "html" | "htm" => "text/html",
        "css" => "text/css",
        "js" | "mjs" => "text/javascript",
        "ts" | "mts" => "text/typescript",
        "zip" => "application/zip",
        "7z" => "application/x-7z-compressed",
        "rar" => "application/vnd.rar",
        _ => return None,
    };

    Some(mime.to_string())
}

fn is_image_mime(mime: Option<&str>) -> bool {
    mime.is_some_and(|m| m.starts_with("image/"))
}

fn open_archive(archive_path: &Path) -> Result<Archive, String> {
    let mut archive = Archive::open(archive_path)
        .map_err(|err| format!("Failed to open archive '{}': {err}", archive_path.display()))?;
    archive.set_memory_budget(rarchive::memory_budget().min(MAX_ARCHIVE_MEMORY_BYTES));
    archive.set_priority(Priority::Low);
    Ok(archive)
}

/// List entries inside an archive without extracting payloads.
/// Uses `rf_archive::list` for RustyFiles' 27+ supported formats (ZIP, 7z, RAR, ISO, TAR, etc.),
/// falling back to `rarchive` if a format isn't matched by `rf_archive::is_supported`.
pub fn list_entries(archive_path: &Path, images_only: bool) -> Result<(Vec<ArchiveEntry>, usize), String> {
    if rf_archive::is_supported(archive_path) {
        let raw_entries = rf_archive::list(archive_path)
            .map_err(|err| format!("Failed to open archive '{}': {err}", archive_path.display()))?;
        let total_entries = raw_entries.len();
        let mut entries = Vec::with_capacity(total_entries);
        for entry in raw_entries {
            let entry_path = normalize_entry_path(&entry.path);
            let name = entry_display_name(&entry_path);
            let mime_type = if entry.is_dir {
                None
            } else {
                guess_mime_type(&entry_path)
            };
            let is_image = !entry.is_dir && is_image_mime(mime_type.as_deref());
            if images_only && !is_image {
                continue;
            }
            entries.push(ArchiveEntry {
                entry_path,
                name,
                is_dir: entry.is_dir,
                size: entry.size,
                mime_type,
                is_image,
            });
        }
        return Ok((entries, total_entries));
    }

    let archive = open_archive(archive_path)?;
    let raw_entries = archive.entries();
    let total_entries = raw_entries.len();

    let mut entries = Vec::with_capacity(total_entries);
    for entry in raw_entries {
        let entry_path = normalize_entry_path(&entry.name);
        let name = entry_display_name(&entry_path);
        let mime_type = if entry.is_dir {
            None
        } else {
            guess_mime_type(&entry_path)
        };
        let is_image = !entry.is_dir && is_image_mime(mime_type.as_deref());

        if images_only && !is_image {
            continue;
        }

        entries.push(ArchiveEntry {
            entry_path,
            name,
            is_dir: entry.is_dir,
            size: entry.size,
            mime_type,
            is_image,
        });
    }

    Ok((entries, total_entries))
}

struct SingleEntrySink {
    target: String,
    matched: bool,
    active: bool,
    bytes: Vec<u8>,
}

impl SingleEntrySink {
    fn new(target: String) -> Self {
        Self {
            target,
            matched: false,
            active: false,
            bytes: Vec::new(),
        }
    }
}

impl Sink for SingleEntrySink {
    fn begin(&mut self, entry: &Entry) -> io::Result<bool> {
        let normalized = normalize_entry_path(&entry.name);
        if !entry.is_dir && !self.matched && normalized == self.target {
            self.matched = true;
            self.active = true;
            let prealloc = entry.size.min(MAX_PREALLOC_BYTES) as usize;
            if prealloc > 0 {
                self.bytes.reserve(prealloc);
            }
            Ok(true)
        } else {
            self.active = false;
            Ok(false)
        }
    }

    fn data(&mut self, bytes: &[u8]) -> io::Result<()> {
        if self.active {
            self.bytes.extend_from_slice(bytes);
        }
        Ok(())
    }

    fn end(&mut self, _entry: &Entry) -> io::Result<()> {
        self.active = false;
        Ok(())
    }
}

/// Stream-extract a single entry's raw bytes from an archive into memory.
pub fn read_entry_bytes(archive_path: &Path, entry_path: &str) -> Result<Vec<u8>, String> {
    let archive = open_archive(archive_path)?;
    let target = normalize_entry_path(entry_path);
    let mut sink = SingleEntrySink::new(target);

    archive.extract(&mut sink).map_err(|err| {
        format!(
            "Failed to extract entry '{entry_path}' from '{}': {err}",
            archive_path.display()
        )
    })?;

    if !sink.matched {
        return Err(format!(
            "Archive entry '{entry_path}' not found in '{}'",
            archive_path.display()
        ));
    }

    Ok(sink.bytes)
}

/// Core [`ArchiveStreamProvider`] implementation backed by `rarchive`.
pub struct RarchiveStreamProvider;

impl ArchiveStreamProvider for RarchiveStreamProvider {
    fn read_entry_bytes(&self, archive_path: &Path, entry_path: &str) -> Result<Vec<u8>, String> {
        read_entry_bytes(archive_path, entry_path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_slashes_and_prefixes() {
        assert_eq!(normalize_entry_path(r".\folder\img.png"), "folder/img.png");
        assert_eq!(normalize_entry_path("/a/b/c.jpg"), "a/b/c.jpg");
        assert_eq!(normalize_entry_path("plain.webp"), "plain.webp");
    }

    #[test]
    fn detects_image_mime_types() {
        assert_eq!(guess_mime_type("a/b.PNG").as_deref(), Some("image/png"));
        assert!(is_image_mime(guess_mime_type("photo.jpeg").as_deref()));
        assert!(!is_image_mime(guess_mime_type("notes.txt").as_deref()));
        assert!(!is_image_mime(None));
    }

    #[test]
    fn lists_real_zip_via_rf_archive() {
        let dir = tempfile::tempdir().unwrap();
        let src_dir = dir.path().join("src");
        std::fs::create_dir_all(&src_dir).unwrap();
        let img = src_dir.join("cover.png");
        let txt = src_dir.join("readme.txt");
        std::fs::write(&img, b"fake-png").unwrap();
        std::fs::write(&txt, b"hello").unwrap();

        let zip_path = dir.path().join("bundle.zip");
        rf_archive::compress(
            &[img, txt],
            &zip_path,
            rf_archive::Format::Zip,
            6,
            &mut |_| {},
            &|| false,
        )
        .unwrap();

        let (all, total) = list_entries(&zip_path, false).unwrap();
        assert_eq!(total, all.len());
        assert!(all.iter().any(|e| e.name == "cover.png" && e.is_image));
        assert!(all.iter().any(|e| e.name == "readme.txt" && !e.is_image));

        let (images, _) = list_entries(&zip_path, true).unwrap();
        assert_eq!(images.len(), 1);
        assert_eq!(images[0].name, "cover.png");
    }
}
