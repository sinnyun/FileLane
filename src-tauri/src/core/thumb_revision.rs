//! Persistent freshness marker INSIDE the generated PNG, never beside the source file.
//! Accept a legacy unmarked PNG only when its cache write postdates the known source
//! write AND change times. No source decode, migration writes, or sidecars on hits.
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::time::UNIX_EPOCH;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct SourceRevision {
    nanos: u64,
    size: u64,
    change: u64,
}

impl SourceRevision {
    pub fn read(path: &Path) -> Option<Self> {
        #[cfg(windows)]
        let file = {
            use std::os::windows::fs::OpenOptionsExt;
            use windows_sys::Win32::Storage::FileSystem::FILE_READ_ATTRIBUTES;
            File::options().access_mode(FILE_READ_ATTRIBUTES).open(path).ok()
        };
        #[cfg(windows)]
        let meta = file.as_ref().map(File::metadata)
            .unwrap_or_else(|| std::fs::metadata(path)).ok()?;
        #[cfg(not(windows))]
        let meta = std::fs::metadata(path).ok()?;
        if !meta.is_file() { return None }
        let nanos = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_nanos();
        #[cfg(windows)]
        let change = file.as_ref().and_then(change_time).unwrap_or(0);
        #[cfg(not(windows))]
        let change = change_time(&meta);
        Some(Self { nanos: nanos.try_into().ok()?, size: meta.len(), change })
    }

    pub fn millis(self) -> u64 { self.nanos / 1_000_000 }
    pub fn token(self) -> String { format!("{:x}-{:x}-{:x}", self.nanos, self.size, self.change) }
    // A legal private ancillary PNG chunk flRv before IEND, ignored by other readers.
    fn chunk(self) -> [u8; 36] {
        let mut b = [0; 36];
        b[..4].copy_from_slice(&24u32.to_be_bytes());
        b[4..8].copy_from_slice(b"flRv");
        b[8..16].copy_from_slice(&self.nanos.to_be_bytes());
        b[16..24].copy_from_slice(&self.size.to_be_bytes());
        b[24..32].copy_from_slice(&self.change.to_be_bytes());
        let crc = crc32fast::hash(&b[4..32]);
        b[32..].copy_from_slice(&crc.to_be_bytes());
        b
    }
    pub fn mark(self, encoded: &mut Vec<u8>) -> bool {
        if !encoded.ends_with(&IEND) { return false }
        encoded.splice(encoded.len()-IEND.len()..encoded.len()-IEND.len(), self.chunk());
        true
    }
    pub fn matches(self, cached: &Path) -> bool {
        let Ok(mut f) = File::open(cached) else { return false };
        let mut tail = [0; 48];
        if f.seek(SeekFrom::End(-48)).is_err() || f.read_exact(&mut tail).is_err()
            || tail[36..] != IEND { return false; }
        if &tail[4..8] == b"flRv" {
            // An existing (even malformed) stamp may never use the legacy fallback.
            return tail[..36] == self.chunk();
        }
        // FileLane before v0.1.7 stored plain PNGs with an atomic cache-write
        // timestamp. Never accept an older image just because mtime was restored.
        let Some(changed) = self.change_nanos() else { return false };
        let Some(written) = f.metadata().ok().and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok()) else { return false };
        if written.as_nanos() <= u128::from(self.nanos.max(changed)) { return false }
        let mut signature = [0; 8];
        f.seek(SeekFrom::Start(0)).is_ok() && f.read_exact(&mut signature).is_ok()
            && signature == *b"\x89PNG\r\n\x1a\n"
    }

    fn change_nanos(self) -> Option<u64> {
        if self.change == 0 { return None; }
        #[cfg(windows)]
        // FILE_BASIC_INFO::ChangeTime is 100ns ticks from 1601, not Unix ns.
        { self.change.checked_sub(116444736000000000)?.checked_mul(100) }
        #[cfg(not(windows))]
        { Some(self.change) }
    }
}
const IEND: [u8;12] = [0,0,0,0,b'I',b'E',b'N',b'D',0xae,0x42,0x60,0x82];

#[cfg(windows)]
fn change_time(file: &File) -> Option<u64> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{FILE_BASIC_INFO, FileBasicInfo, GetFileInformationByHandleEx};
    let mut info = FILE_BASIC_INFO::default();
    // SAFETY: the same attributes-only handle supplied the metadata and remains alive.
    let success = unsafe { GetFileInformationByHandleEx(file.as_raw_handle().cast(), FileBasicInfo,
        (&mut info as *mut FILE_BASIC_INFO).cast(), std::mem::size_of_val(&info) as u32) };
    (success != 0).then_some(info.ChangeTime as u64)
}
#[cfg(unix)]
fn change_time(meta: &std::fs::Metadata) -> u64 {
    use std::os::unix::fs::MetadataExt;
    (meta.ctime() as u64).wrapping_mul(1_000_000_000).wrapping_add(meta.ctime_nsec() as u64)
}
#[cfg(not(any(windows, unix)))]
fn change_time(_: &std::fs::Metadata) -> u64 { 0 }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_png_hit_reuses_bytes_without_rewrite_but_external_edit_with_restored_mtime_misses() {
        use std::time::{Duration, SystemTime};
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("untouched.psd");
        let cache = dir.path().join("legacy.lod1.png");
        std::fs::write(&src, b"one").unwrap();
        let time = std::fs::metadata(&src).unwrap().modified().unwrap();
        let before = SourceRevision::read(&src).unwrap();
        std::thread::sleep(Duration::from_millis(25));
        image::DynamicImage::new_rgb8(4, 4).save(&cache).unwrap();
        let original = std::fs::read(&cache).unwrap();
        let written = std::fs::metadata(&cache).unwrap().modified().unwrap();
        assert!(before.matches(&cache));
        assert_eq!(std::fs::read(&cache).unwrap(), original);
        assert_eq!(std::fs::metadata(&cache).unwrap().modified().unwrap(), written);
        assert!(!SourceRevision {change: 0, ..before}.matches(&cache));
        std::thread::sleep(Duration::from_millis(25));
        std::fs::write(&src, b"two").unwrap();
        File::options().write(true).open(&src).unwrap().set_modified(time).unwrap();
        let changed = SourceRevision::read(&src).unwrap();
        assert_eq!(before.nanos, changed.nanos);
        assert_eq!(before.size, changed.size);
        assert!(!changed.matches(&cache));
        // A stale but marked PNG cannot pass as legacy even when sync touches its mtime.
        let mut marked = original;
        assert!(before.mark(&mut marked));
        std::fs::write(&cache, &marked).unwrap();
        let future = SystemTime::now() + Duration::from_secs(60);
        File::options().write(true).open(&cache).unwrap().set_modified(future).unwrap();
        assert!(!changed.matches(&cache));
        // Other files ending in IEND are not legacy thumbnails.
        let mut invalid = vec![0;64]; invalid.extend_from_slice(&IEND);
        std::fs::write(&cache, invalid).unwrap();
        File::options().write(true).open(&cache).unwrap().set_modified(future).unwrap();
        assert!(!changed.matches(&cache));
    }

    #[test]
    fn png_carries_exact_source_stamp_even_across_a_cold_open() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("source");
        let target = dir.path().join("thumb.png");
        std::fs::write(&src, b"one").unwrap();
        let old = SourceRevision::read(&src).unwrap();
        image::DynamicImage::new_rgb8(4, 4).save(&target).unwrap();
        let mut png = std::fs::read(&target).unwrap();
        // Unmarked compatibility, strict ordering, is covered separately.
        assert!(old.mark(&mut png));
        std::fs::write(&target, png).unwrap();
        assert!(SourceRevision::read(&src).unwrap().matches(&target));
        assert_eq!(image::open(&target).unwrap().width(), 4);
        let old_time = std::fs::metadata(&src).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(&src, b"two").unwrap();
        File::options().write(true).open(&src).unwrap().set_modified(old_time).unwrap();
        let newer = SourceRevision::read(&src).unwrap();
        assert_eq!(newer.millis(), old.millis());
        assert_ne!(newer.token(), old.token());
        assert!(!newer.matches(&target));
    }
}
