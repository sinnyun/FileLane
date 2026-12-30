use super::*;

pub(super) struct Entry {
    name: String,
    icon: String,
    dir: String,
}

#[cfg(not(windows))]
pub(super) fn read() -> Vec<Entry> {
    Vec::new()
}

#[cfg(windows)]
pub(super) fn read() -> Vec<Entry> {
    use winreg::{
        RegKey,
        enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE},
    };
    let mut entries = Vec::new();
    for hive in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        for key in [
            r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
            r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
        ] {
            let Ok(root) = RegKey::predef(hive).open_subkey(key) else {
                continue;
            };
            for id in root.enum_keys().flatten() {
                let Ok(app) = root.open_subkey(id) else {
                    continue;
                };
                if let Ok(name) = app.get_value("DisplayName") {
                    entries.push(Entry {
                        name,
                        icon: app.get_value("DisplayIcon").unwrap_or_default(),
                        dir: app.get_value("InstallLocation").unwrap_or_default(),
                    });
                }
            }
        }
    }
    entries
}

fn key(name: &str) -> String {
    name.to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect()
}

fn candidate(path: &str, names: &[String]) -> Option<PathBuf> {
    let raw = path
        .rsplit_once(',')
        .filter(|(_, i)| i.trim().parse::<i32>().is_ok())
        .map_or(path, |(p, _)| p);
    let p = PathBuf::from(expand_env_vars(raw.trim().trim_matches('"')));
    let stem = p.file_stem()?.to_str()?;
    if !p.is_absolute()
        || !p.extension()?.eq_ignore_ascii_case("exe")
        || !names.contains(&key(stem))
        || key(stem).starts_with("unins")
        || key(stem).ends_with("setup")
    {
        return None;
    }
    Some(p)
}

pub(super) fn resolve(entries: &[Entry], spec: &ManagedAppSpec) -> Option<PathBuf> {
    let mut hints = vec![spec.name.as_str()];
    if let AppDownloadSource::GithubRelease { repo, .. } = &spec.source {
        hints.push(repo);
    }
    if let Some(stem) = spec
        .executable_name
        .as_deref()
        .and_then(|s| Path::new(s).file_stem())
        .and_then(|s| s.to_str())
    {
        hints.push(stem);
    }
    let names: Vec<_> = hints
        .iter()
        .map(|n| key(n))
        .filter(|s| !s.is_empty())
        .collect();
    for entry in entries {
        let display = key(&entry.name);
        if !names.iter().any(|n| {
            display.strip_prefix(n).is_some_and(|tail| {
                tail.is_empty()
                    || tail.starts_with(char::is_numeric)
                    || matches!(tail, "x64" | "x86" | "arm64")
            })
        }) {
            continue;
        }
        if let Some(exe) = candidate(&entry.icon, &names).filter(|p| is_valid_binary(p)) {
            return Some(exe);
        }
        let dir = PathBuf::from(expand_env_vars(entry.dir.trim().trim_matches('"')));
        if dir.is_absolute() {
            for hint in &hints {
                let leaf = format!("{hint}.exe");
                if github_release::safe_leaf(&leaf) {
                    let path = dir.join(leaf);
                    if let Some(exe) =
                        candidate(&path.to_string_lossy(), &names).filter(|p| is_valid_binary(p))
                    {
                        return Some(exe);
                    }
                }
            }
        }
    }
    None
}

#[test]
fn icon_must_point_to_matching_application() {
    let dir = std::env::temp_dir();
    let exe = dir.join("Demo Tool.exe");
    let names = vec![key("demo-tool")];
    assert_eq!(
        candidate(&format!("\"{}\",0", exe.display()), &names),
        Some(exe)
    );
    for bad in ["unins000.exe", "Demo Tool.ico", "Demo Tool Setup.exe"] {
        assert!(candidate(&dir.join(bad).to_string_lossy(), &names).is_none());
    }
}
