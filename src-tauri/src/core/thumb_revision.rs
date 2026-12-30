//! Persistent freshness marker INSIDE the generated PNG, never beside the source file.
//! Old unmarked live thumbnails are regenerated once. No sidecars to migrate/prune.
use std::fs::{File, Metadata};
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
        let meta = std::fs::metadata(path).ok()?;
        if !meta.is_file() { return None }
        let nanos = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_nanos();
        Some(Self { nanos: nanos.try_into().ok()?, size: meta.len(), change: change_time(path, &meta) })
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
        let mut tail = [0;48];
        File::open(cached).and_then(|mut f| {
            f.seek(SeekFrom::End(-48))?;
            f.read_exact(&mut tail)
        }).is_ok() && tail[..36] == self.chunk() && tail[36..] == IEND
    }
}
const IEND: [u8;12] = [0,0,0,0,b'I',b'E',b'N',b'D',0xae,0x42,0x60,0x82];

#[cfg(windows)]
fn change_time(path: &Path, meta: &Metadata) -> u64 {
    use std::os::windows::{fs::{MetadataExt, OpenOptionsExt}, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{FILE_BASIC_INFO, FILE_READ_ATTRIBUTES, FileBasicInfo, GetFileInformationByHandleEx};
    // Metadata-only access: no hydration/read of the source bytes.
    let file = File::options().access_mode(FILE_READ_ATTRIBUTES).open(path);
    if let Ok(f) = file {
        let mut info = FILE_BASIC_INFO::default();
        // SAFETY: file remains open and the buffer is exactly one FILE_BASIC_INFO.
        if unsafe { GetFileInformationByHandleEx(f.as_raw_handle().cast(),FileBasicInfo,(&mut info as *mut FILE_BASIC_INFO).cast(),std::mem::size_of_val(&info) as u32) } != 0 {
            return info.ChangeTime as u64;
        }
    }
    meta.creation_time()
}
#[cfg(unix)]
fn change_time(_: &Path, meta: &Metadata) -> u64 {
    use std::os::unix::fs::MetadataExt;
    (meta.ctime() as u64).wrapping_mul(1_000_000_000).wrapping_add(meta.ctime_nsec() as u64)
}
#[cfg(not(any(windows, unix)))]
fn change_time(_: &Path, _: &Metadata) -> u64 { 0 }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn png_carries_exact_source_stamp_even_across_a_cold_open() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("source");
        let target = dir.path().join("thumb.png");
        std::fs::write(&src, b"one").unwrap();
        let old = SourceRevision::read(&src).unwrap();
        image::DynamicImage::new_rgb8(4, 4).save(&target).unwrap();
        let mut png = std::fs::read(&target).unwrap();
        assert!(!old.matches(&target));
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
