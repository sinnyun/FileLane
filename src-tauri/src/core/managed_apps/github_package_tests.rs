use super::*;
use std::io::BufRead;

fn zip_file(path: &Path, entries: &[(&str, &[u8])]) {
    let mut z = zip::ZipWriter::new(fs::File::create(path).unwrap());
    for (name, data) in entries {
        z.start_file(*name, zip::write::SimpleFileOptions::default())
            .unwrap();
        z.write_all(data).unwrap();
    }
    z.finish().unwrap();
}
fn pe() -> Vec<u8> {
    // Diagnostic signature only, has no code/sections, cannot be launched.
    let mut b = vec![0u8; 45056];
    b[..2].copy_from_slice(b"MZ");
    b[60..64].copy_from_slice(&128u32.to_le_bytes());
    b[128..132].copy_from_slice(b"PE\0\0");
    b
}
#[test]
fn mismatched_hash_bad_magic_and_zip_paths_are_rejected_without_overwrite() {
    let tmp = tempfile::tempdir().unwrap();
    let f = tmp.path().join("test.zip");
    zip_file(&f, &[("bin/Data.txt", b"hello")]);
    let len = fs::metadata(&f).unwrap().len();
    let digest = verify(&f, AppInstallKind::PortableZip, len, None).unwrap();
    assert!(verify(&f, AppInstallKind::PortableZip, len + 1, None).is_err());
    assert!(verify(&f, AppInstallKind::PortableZip, len, Some("sha256:00")).is_err());
    assert_eq!(
        verify(
            &f,
            AppInstallKind::PortableZip,
            len,
            Some(&format!("sha256:{digest}"))
        )
        .unwrap(),
        digest
    );
    assert!(verify(&f, AppInstallKind::InstallerExe, len, None).is_err());
    let dest = tmp.path().join("view");
    fs::create_dir(&dest).unwrap();
    safe_extract(&f, &dest).unwrap();
    fs::write(dest.join("bin/Data.txt"), b"keep").unwrap();
    assert!(safe_extract(&f, &dest).is_err());
    assert_eq!(fs::read(dest.join("bin/Data.txt")).unwrap(), b"keep");
    assert!(!safe_leaf("../x"));
    assert!(!safe_leaf("x:Zone.Identifier"));
    assert!(!safe_leaf("CON.txt"));
}
#[tokio::test]
async fn redirect_byte_progress_and_interrupted_transfer() {
    use std::net::TcpListener;
    let sock = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let addr = sock.local_addr().unwrap();
    let server = std::thread::spawn(move || {
        for _ in 0..3 {
            let (mut s, _) = sock.accept().unwrap();
            let mut line = String::new();
            let mut r = std::io::BufReader::new(s.try_clone().unwrap());
            r.read_line(&mut line).unwrap();
            let path = line.clone();
            loop {
                line.clear();
                r.read_line(&mut line).unwrap();
                if line == "\r\n" || line.is_empty() {
                    break;
                }
            }
            if path.contains(" /redirect ") {
                write!(s,"HTTP/1.1 302 Found\r\nLocation: http://{addr}/ok\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap()
            } else {
                let b = if path.contains(" /ok ") {
                    "fixture"
                } else {
                    "x"
                };
                write!(
                    s,
                    "HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\n{b}"
                )
                .unwrap()
            }
        }
    });
    let c = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let mut f = tempfile::tempfile().unwrap();
    let mut seen = Vec::new();
    assert_eq!(
        stream_verified(&c, &format!("http://{addr}/redirect"), &mut f, 7, |n, t| {
            seen.push((n, t))
        })
        .await
        .unwrap(),
        7
    );
    assert_eq!(seen.last(), Some(&(7, 7)));
    assert!(
        stream_verified(&c, &format!("http://{addr}/cut"), &mut f, 7, |_, _| {})
            .await
            .is_err()
    );
    server.join().unwrap();
}
#[test]
#[ignore = "run alone with FILELANE_TEST_PROFILE equal to an empty temporary LOCALAPPDATA"]
fn isolated_download_install_reopen_remove_preserves_unrelated_files() {
    let profile = PathBuf::from(
        std::env::var_os("FILELANE_TEST_PROFILE").expect("provide synthetic profile"),
    );
    assert_eq!(
        Some(profile.as_os_str()),
        std::env::var_os("LOCALAPPDATA").as_deref()
    );
    assert!(
        profile.is_absolute() && profile.is_dir() && profile.read_dir().unwrap().next().is_none()
    );
    let spec = gh_spec(
        "fixture",
        "Fixture",
        AppCategory::Custom,
        "fixture",
        "owner",
        "fixture",
        &[],
        Some("fixture.exe"),
        &[],
        None,
    );
    let root = managed_tools::read_apps_storage_dir().unwrap();
    let cache = child_dir(&root, &["_installers", "fixture", "987"], true)
        .unwrap()
        .join("fixture.zip");
    let fixture = pe();
    zip_file(
        &cache,
        &[
            ("bundle/fixture.exe", &fixture),
            ("bundle/data.txt", b"dependency"),
        ],
    );
    let size = fs::metadata(&cache).unwrap().len();
    let h = verify(&cache, AppInstallKind::PortableZip, size, None).unwrap();
    let p = DownloadedPackage {
        name: "fixture.zip".into(),
        repository: "owner/fixture".into(),
        tag: "v2".into(),
        size,
        kind: AppInstallKind::PortableZip,
        path: cache.to_string_lossy().into_owned(),
        digest: Some(format!("sha256:{h}")),
        id: 987,
        sha256: h,
    };
    update_override("fixture", |o| o.downloaded = Some(p.clone())).unwrap();
    let status = || {
        let cfg = managed_tools::read_tools_config();
        detect_app_status(&[], &spec, &cfg, &read_overrides_from(&cfg), None, None)
    };
    assert!(!status().installed);
    assert_eq!(status().downloaded.unwrap().id, 987);
    let sentinel = root.join("unrelated.txt");
    fs::write(&sentinel, b"keep").unwrap();
    install(&spec, &p).unwrap();
    let installed = status();
    assert!(installed.installed);
    assert_eq!(installed.source, "managed");
    let exe = PathBuf::from(installed.path.unwrap());
    assert_eq!(
        fs::read(exe.parent().unwrap().join("data.txt")).unwrap(),
        b"dependency"
    );
    let previous_path = exe.clone();
    install(&spec, &p).unwrap();
    let new_path = PathBuf::from(status().path.unwrap());
    assert_ne!(previous_path, new_path);
    assert!(previous_path.exists());
    let ov = read_overrides_from(&managed_tools::read_tools_config());
    remove_owned_portable(&spec, ov.get("fixture").unwrap()).unwrap();
    assert!(!new_path.exists());
    assert!(previous_path.exists() && cache.exists());
    assert_eq!(fs::read(&sentinel).unwrap(), b"keep");
    let original = fs::read(&cache).unwrap();
    fs::write(&cache, b"not a zip").unwrap();
    assert!(install(&spec, &p).is_err());
    assert!(clear_package(&spec, &p).is_err());
    fs::write(&cache, original).unwrap();
    clear_package(&spec, &p).unwrap();
    assert!(!cache.exists() && previous_path.exists());
    assert_eq!(fs::read(&sentinel).unwrap(), b"keep");
}
#[tokio::test]
#[ignore = "optional public GitHub smoke, read-only release metadata and plain text hash manifest only"]
async fn official_release_and_plain_text_digest() {
    let r = github_release::fetch("PowerShell", "PowerShell", false, Some("v7.5.3"))
        .await
        .unwrap();
    let m = r
        .packages
        .iter()
        .find(|a| a.name == "hashes.sha256")
        .unwrap();
    let binary_count = r
        .packages
        .iter()
        .filter(|a| a.name.ends_with("win-x64.msi"))
        .count();
    assert_eq!(binary_count, 1);
    let url =
        github_release::browser_url("PowerShell", "PowerShell", &r.tag_name, &m.name).unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("manifest.txt");
    let mut f = fs::File::create(&path).unwrap();
    let c = reqwest::Client::builder()
        .https_only(true)
        .user_agent(managed_tools::TOOLS_USER_AGENT)
        .timeout(Duration::from_secs(30))
        .build()
        .unwrap();
    let n = stream_verified(&c, &url, &mut f, m.size, |_, _| {})
        .await
        .unwrap();
    drop(f);
    let sha = hash(&path).unwrap();
    assert_eq!(m.digest.as_deref(), Some(format!("sha256:{sha}").as_str()));
    let bytes=fs::read(&path).unwrap();
    let manifest=if bytes.starts_with(&[0xff,0xfe]) || bytes.get(1)==Some(&0) {
        String::from_utf16(&bytes.chunks_exact(2).map(|pair|u16::from_le_bytes([pair[0],pair[1]])).collect::<Vec<_>>()).unwrap()
    }else{String::from_utf8(bytes).unwrap()};
    assert!(manifest.to_ascii_lowercase().contains("powershell-7.5.3-win-x64.msi"));
    println!(
        "PowerShell {}: {} assets, one x64 MSI; read {} plaintext bytes SHA256 {}, metadata backend {}",
        r.tag_name,
        r.packages.len(),
        n,
        sha,
        if m.api_id.is_some() {
            "REST"
        } else {
            "official release page"
        }
    );
}
