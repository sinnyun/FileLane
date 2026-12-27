use std::path::{Path, PathBuf};

/// Normalize a path string into the native OS representation.
///
/// On Windows, Win32 Shell/COM APIs (`SHCreateItemFromParsingName`,
/// `IShellItemImageFactory`, `IFileOperation`, `ILCreateFromPathW`, etc.)
/// reject forward slashes (`/`) or malformed duplicate separators (`D://a///b`).
///
/// Rules on Windows:
/// - Converts `/` to `\`.
/// - Preserves leading UNC (`\\server\share`) and extended-length (`\\?\`, `\\.\`) prefixes.
/// - Collapses any redundant internal `\\` runs into a single `\`.
/// - Trims stray trailing `\` except for a drive root (`C:\`).
/// - Leaves non-filesystem shell namespace strings (e.g. `::{CLSID}`) untouched.
pub fn to_os_path_str(raw: &str) -> String {
    #[cfg(not(windows))]
    {
        raw.to_string()
    }
    #[cfg(windows)]
    {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.starts_with("::") {
            return trimmed.to_string();
        }
        let replaced = trimmed.replace('/', "\\");

        let (prefix, rest) = if let Some(r) = replaced.strip_prefix(r"\\?\") {
            (r"\\?\", r)
        } else if let Some(r) = replaced.strip_prefix(r"\\.\") {
            (r"\\.\", r)
        } else if let Some(r) = replaced.strip_prefix(r"\\") {
            (r"\\", r)
        } else {
            ("", replaced.as_str())
        };

        let mut out = String::with_capacity(replaced.len());
        out.push_str(prefix);

        let mut prev_sep = false;
        for ch in rest.chars() {
            if ch == '\\' {
                if !prev_sep {
                    out.push('\\');
                    prev_sep = true;
                }
            } else {
                out.push(ch);
                prev_sep = false;
            }
        }

        // Trim trailing backslash unless it is a drive root (e.g. `C:\`) or bare prefix.
        while out.ends_with('\\') && out.len() > prefix.len() {
            let without = &out[..out.len() - 1];
            let bytes = without.as_bytes();
            let is_drive_root =
                bytes.len() == prefix.len() + 2 && bytes[prefix.len()].is_ascii_alphabetic() && bytes[prefix.len() + 1] == b':';
            if is_drive_root {
                break;
            }
            out.pop();
        }

        out
    }
}

/// Normalize a `Path` into a canonical native OS `PathBuf`.
pub fn to_os_path(path: impl AsRef<Path>) -> PathBuf {
    #[cfg(not(windows))]
    {
        path.as_ref().to_path_buf()
    }
    #[cfg(windows)]
    {
        PathBuf::from(to_os_path_str(&path.as_ref().to_string_lossy()))
    }
}

/// Normalize a slice of path strings into native OS `PathBuf`s.
pub fn to_os_paths(paths: &[String]) -> Vec<PathBuf> {
    paths.iter().map(|p| to_os_path(p)).collect()
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn normalizes_forward_and_duplicate_slashes_on_windows() {
        assert_eq!(
            to_os_path_str("D:/桌面文件夹/套图0306/整体/蜀都EC12.jpg"),
            r"D:\桌面文件夹\套图0306\整体\蜀都EC12.jpg"
        );
        assert_eq!(
            to_os_path_str("D://foo///bar\\\\baz/"),
            r"D:\foo\bar\baz"
        );
        assert_eq!(to_os_path_str("D:/"), r"D:\");
        assert_eq!(to_os_path_str("D:\\\\\\"), r"D:\");
    }

    #[test]
    fn preserves_unc_extended_and_shell_namespace_paths() {
        assert_eq!(
            to_os_path_str("//server/share/a//b/"),
            r"\\server\share\a\b"
        );
        assert_eq!(
            to_os_path_str(r"\\?\D:\foo\\bar\"),
            r"\\?\D:\foo\bar"
        );
        assert_eq!(
            to_os_path_str("::{20D04FE0-3AEA-1069-A2D8-08002B30309D}"),
            "::{20D04FE0-3AEA-1069-A2D8-08002B30309D}"
        );
    }
}
