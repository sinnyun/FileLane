use std::io::Cursor;

use image::ImageEncoder;
use image::codecs::png::{CompressionType, FilterType, PngEncoder};

use crate::shared::protocol::{
    ClipboardGetFilesResponse, ClipboardHasFilesResponse, ClipboardMode, ClipboardSetFilesRequest,
    ClipboardSetFilesResponse, ShellBuildMenuResponse, ShellDeferredSubmenuDto,
    ShellFillDeferredRequest, ShellFillDeferredResponse, ShellInvokeMenuRequest,
    ShellInvokeOpenWithRequest, ShellInvokeSimpleResponse, ShellInvokeVerbRequest,
    ShellListOpenWithRequest, ShellListOpenWithResponse, ShellMenuInvokeResponse,
    ShellMenuItemDto, ShellMenuOutcome, ShellMenuTargetKind, ShellMenuTargetRequest,
    ShellOpenWithAppDto, ShellReleaseMenuRequest, ShellReleaseMenuResponse,
    ShellShowNativeMenuRequest, ShellShowNativeMenuResponse,
};

/// Verbs already provided by FileLane's own browse-mode context menu (or non-functional
/// outside Explorer), filtered out of "更多选项" just like rustyfiles.
const HIDDEN_VERBS: &[&str] = &[
    "open",
    "opennewwindow",
    "opennewtab",
    "opennewprocess",
    "explore",
    "cut",
    "copy",
    "paste",
    "pastelink",
    "delete",
    "rename",
    "properties",
    "link",
    "copyaspath",
    "pintohome",
    "pintohomefile",
    "pintostartscreen",
    "unpinfromstartscreen",
    "openas",
];

/// Returns `true` when `verb` duplicates an app command or is Explorer-only.
pub fn is_hidden_verb(verb: &str) -> bool {
    if verb.is_empty() {
        return false;
    }
    let lower = verb.to_ascii_lowercase();
    HIDDEN_VERBS.contains(&lower.as_str())
}

/// Remove leading, trailing, and consecutive duplicate separators from a menu item list.
pub fn tidy_menu_items(items: Vec<ShellMenuItemDto>) -> Vec<ShellMenuItemDto> {
    let mut out: Vec<ShellMenuItemDto> = Vec::with_capacity(items.len());
    for mut item in items {
        if item.separator {
            if out.last().is_none_or(|last| last.separator) {
                continue;
            }
            out.push(item);
            continue;
        }
        if !item.children.is_empty() {
            item.children = tidy_menu_items(item.children);
            if item.children.is_empty() && item.deferred.is_none() && item.id == 0 {
                continue;
            }
        }
        out.push(item);
    }
    while out.last().is_some_and(|last| last.separator) {
        out.pop();
    }
    out
}

/// Filter out verbs already shown in FileLane's own panel (including the native "Open with"
/// submenu which is surfaced via `shell:list-open-with`).
pub fn filter_shell_items(items: Vec<ShellMenuItemDto>) -> Vec<ShellMenuItemDto> {
    let filtered: Vec<ShellMenuItemDto> = items
        .into_iter()
        .filter(|item| {
            if item.separator {
                return true;
            }
            if is_hidden_verb(&item.verb) {
                return false;
            }
            // Drop the shell's "Open with" container (its child verb is "openas").
            if !item.children.is_empty()
                && item
                    .children
                    .iter()
                    .any(|c| c.verb.eq_ignore_ascii_case("openas"))
            {
                return false;
            }
            true
        })
        .collect();
    tidy_menu_items(filtered)
}

/// Zero-dependency standard base64 encoder for tiny PNG data URLs.
pub fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

/// Encode top-down BGRA pixels into a `data:image/png;base64,...` URL.
pub fn bgra_to_png_data_url(width: u32, height: u32, bgra: &[u8], monochrome: bool) -> Option<String> {
    if width == 0 || height == 0 || bgra.len() != (width as usize * height as usize * 4) {
        return None;
    }
    let mut rgba = vec![0u8; bgra.len()];
    for (src, dst) in bgra.chunks_exact(4).zip(rgba.chunks_exact_mut(4)) {
        if monochrome {
            // Preserve the mask alpha; CSS tints monochrome icons using currentColor.
            dst[0] = 0;
            dst[1] = 0;
            dst[2] = 0;
            dst[3] = src[3];
        } else {
            let a = src[3];
            let (b, g, r) = (src[0], src[1], src[2]);
            if a > 0 && a < 255 {
                let af = a as f32 / 255.0;
                dst[0] = ((r as f32 / af).round().min(255.0)) as u8;
                dst[1] = ((g as f32 / af).round().min(255.0)) as u8;
                dst[2] = ((b as f32 / af).round().min(255.0)) as u8;
                dst[3] = a;
            } else {
                dst[0] = r;
                dst[1] = g;
                dst[2] = b;
                dst[3] = a;
            }
        }
    }
    let mut png_bytes = Vec::new();
    let encoder = PngEncoder::new_with_quality(
        Cursor::new(&mut png_bytes),
        CompressionType::Fast,
        FilterType::NoFilter,
    );
    encoder
        .write_image(&rgba, width, height, image::ExtendedColorType::Rgba8)
        .ok()?;
    Some(format!("data:image/png;base64,{}", encode_base64(&png_bytes)))
}

#[cfg(windows)]
mod win_impl {
    use std::path::PathBuf;
    use std::sync::mpsc;
    use std::time::Duration;

    use rf_win::ctxmenu::{MenuOutcome, ShellIcon, ShellItem, ShellTarget};

    use super::*;

    const MENU_TIMEOUT: Duration = Duration::from_secs(6);
    const OPEN_WITH_TIMEOUT: Duration = Duration::from_secs(5);
    const CLIPBOARD_TIMEOUT: Duration = Duration::from_secs(4);

    #[repr(C)]
    #[derive(Default)]
    struct WinPoint {
        x: i32,
        y: i32,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetCursorPos(lp_point: *mut WinPoint) -> i32;
    }

    /// Resolve physical screen coordinates via Win32 `GetCursorPos` (DPI-accurate across
    /// mixed-DPI monitors, matching RustyFiles), falling back to caller coordinates.
    fn resolve_cursor_pos(fallback: (i32, i32)) -> (i32, i32) {
        let mut pt = WinPoint::default();
        // SAFETY: `pt` is a valid stack-allocated Win32 POINT.
        let ok = unsafe { GetCursorPos(&mut pt) };
        if ok != 0 {
            (pt.x, pt.y)
        } else {
            fallback
        }
    }

    fn icon_to_dto(icon: Option<&ShellIcon>) -> (Option<String>, bool) {
        let Some(ic) = icon else {
            return (None, false);
        };
        let url = bgra_to_png_data_url(ic.width, ic.height, &ic.bgra, ic.monochrome);
        (url, ic.monochrome)
    }

    fn convert_item(item: &ShellItem) -> ShellMenuItemDto {
        let (icon_data_url, icon_monochrome) = icon_to_dto(item.icon.as_ref());
        ShellMenuItemDto {
            id: item.id,
            label: item.label.clone(),
            hint: item.hint.clone(),
            mnemonic: item.mnemonic.map(|c| c.to_string()),
            verb: item.verb.clone(),
            icon_data_url,
            icon_monochrome,
            enabled: item.enabled,
            checked: item.checked,
            separator: item.separator,
            children: item.children.iter().map(convert_item).collect(),
            deferred: item.deferred,
        }
    }

    // The index uses '/' for stable keys. SHParseDisplayName needs native
    // separators for drive and UNC paths. Keep shell namespace names intact.
    fn shell_path(raw: &str) -> PathBuf {
        crate::core::win_path::to_os_path(raw)
    }

    fn to_target(
        kind: ShellMenuTargetKind,
        paths: &[String],
        dir: Option<&str>,
    ) -> Result<ShellTarget, String> {
        match kind {
            ShellMenuTargetKind::Background => {
                let raw = dir
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| paths.first().map(|s| s.as_str()))
                    .ok_or_else(|| "缺少目标目录".to_string())?;
                Ok(ShellTarget::Background(shell_path(raw)))
            }
            ShellMenuTargetKind::One => {
                let raw = paths
                    .first()
                    .map(|s| s.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| dir.filter(|s| !s.trim().is_empty()))
                    .ok_or_else(|| "缺少目标路径".to_string())?;
                Ok(ShellTarget::One(shell_path(raw)))
            }
            ShellMenuTargetKind::Items => {
                let list: Vec<PathBuf> = paths
                    .iter()
                    .filter(|s| !s.trim().is_empty())
                    .map(|path| shell_path(path))
                    .collect();
                if list.is_empty() {
                    return Err("缺少目标文件或文件夹".to_string());
                }
                Ok(ShellTarget::Items(list))
            }
        }
    }

    fn map_outcome(outcome: MenuOutcome) -> ShellMenuInvokeResponse {
        match outcome {
            MenuOutcome::Dismissed => ShellMenuInvokeResponse {
                outcome: ShellMenuOutcome::Dismissed,
                verb: None,
                path: None,
            },
            MenuOutcome::Rename => ShellMenuInvokeResponse {
                outcome: ShellMenuOutcome::Rename,
                verb: Some("rename".to_string()),
                path: None,
            },
            MenuOutcome::Invoked(verb) => ShellMenuInvokeResponse {
                outcome: ShellMenuOutcome::Invoked,
                verb: (!verb.is_empty()).then_some(verb),
                path: None,
            },
            MenuOutcome::Custom(_) => ShellMenuInvokeResponse {
                outcome: ShellMenuOutcome::Dismissed,
                verb: None,
                path: None,
            },
            MenuOutcome::OpenLocation(path) => ShellMenuInvokeResponse {
                outcome: ShellMenuOutcome::OpenLocation,
                verb: Some("opencontaining".to_string()),
                path: Some(path.to_string_lossy().into_owned()),
            },
            MenuOutcome::NewFolder => ShellMenuInvokeResponse {
                outcome: ShellMenuOutcome::NewFolder,
                verb: Some("newfolder".to_string()),
                path: None,
            },
            MenuOutcome::NewFile(path) => ShellMenuInvokeResponse {
                outcome: ShellMenuOutcome::NewFile,
                verb: None,
                path: Some(path.to_string_lossy().into_owned()),
            },
        }
    }

    pub fn build_menu(req: ShellMenuTargetRequest) -> Result<ShellBuildMenuResponse, String> {
        let target = to_target(req.target_kind, &req.paths, req.dir.as_deref())?;
        let extended = req.extended;
        let (tx, rx) = mpsc::channel();
        rf_win::sta::run_menu(move |owner| {
            let res = if extended {
                rf_win::ctxmenu::build(owner, &target, true)
            } else {
                rf_win::ctxmenu::build_deferring(owner, &target)
            };
            let _ = tx.send(res.map_err(|e| format!("{e:#}")));
        });
        let (session_id, raw_items) = rx
            .recv_timeout(MENU_TIMEOUT)
            .map_err(|_| "构建系统右键菜单超时".to_string())??;
        let converted: Vec<ShellMenuItemDto> = raw_items.iter().map(convert_item).collect();
        let items = filter_shell_items(converted);
        Ok(ShellBuildMenuResponse {
            supported: true,
            session_id: Some(session_id),
            items,
            reason: None,
        })
    }

    pub fn fill_deferred(req: ShellFillDeferredRequest) -> Result<ShellFillDeferredResponse, String> {
        let session_id = req.session_id;
        let (tx, rx) = mpsc::channel();
        rf_win::sta::run_menu(move |_| {
            let res = rf_win::ctxmenu::fill_deferred(session_id).map_err(|e| format!("{e:#}"));
            let _ = tx.send(res);
        });
        let filled = rx
            .recv_timeout(MENU_TIMEOUT)
            .map_err(|_| "加载系统子菜单超时".to_string())??;
        let submenus = filled
            .into_iter()
            .map(|(deferred_id, children)| ShellDeferredSubmenuDto {
                deferred_id,
                items: tidy_menu_items(children.iter().map(convert_item).collect()),
            })
            .collect();
        Ok(ShellFillDeferredResponse { submenus })
    }

    pub fn invoke_menu(req: ShellInvokeMenuRequest) -> Result<ShellMenuInvokeResponse, String> {
        let session_id = req.session_id;
        let item_id = req.item_id;
        let screen = (req.screen_x.unwrap_or(0), req.screen_y.unwrap_or(0));
        let (tx, rx) = mpsc::channel();
        rf_win::sta::run_menu(move |owner| {
            let res =
                rf_win::ctxmenu::invoke(owner, session_id, item_id, screen).map_err(|e| format!("{e:#}"));
            let _ = tx.send(res);
        });
        let outcome = rx
            .recv_timeout(MENU_TIMEOUT)
            .map_err(|_| "执行系统菜单命令超时".to_string())??;
        Ok(map_outcome(outcome))
    }

    pub fn release_menu(req: ShellReleaseMenuRequest) -> Result<ShellReleaseMenuResponse, String> {
        let session_id = req.session_id;
        rf_win::sta::run_menu(move |_| {
            rf_win::ctxmenu::release(session_id);
        });
        Ok(ShellReleaseMenuResponse { released: true })
    }

    pub fn show_native_menu(
        req: ShellShowNativeMenuRequest,
    ) -> Result<ShellShowNativeMenuResponse, String> {
        let target = to_target(req.target_kind, &req.paths, req.dir.as_deref())?;
        let screen = resolve_cursor_pos((req.screen_x, req.screen_y));
        let extended = req.extended;
        let (tx, rx) = mpsc::channel();
        rf_win::sta::run_menu(move |owner| {
            let res = match target {
                ShellTarget::Items(items) => {
                    rf_win::ctxmenu::show_for_items(owner, &items, screen, extended, &[])
                }
                ShellTarget::One(item) => {
                    rf_win::ctxmenu::show_for_one(owner, &item, screen, extended, &[])
                }
                ShellTarget::Desktop(dir) => {
                    rf_win::ctxmenu::show_for_desktop(owner, &dir, screen, extended, &[], &[])
                }
                ShellTarget::Background(dir) => {
                    rf_win::ctxmenu::show_for_background(owner, &dir, screen, extended, &[])
                }
            };
            let _ = tx.send(res.map_err(|e| format!("{e:#}")));
        });
        // Native menu stays open while user browses, so do not impose a short timeout.
        let outcome = rx
            .recv()
            .map_err(|_| "系统经典菜单线程已退出".to_string())??;
        let mapped = map_outcome(outcome);
        Ok(ShellShowNativeMenuResponse {
            supported: true,
            outcome: mapped.outcome,
            verb: mapped.verb,
            path: mapped.path,
        })
    }

    pub fn list_open_with(req: ShellListOpenWithRequest) -> Result<ShellListOpenWithResponse, String> {
        let paths: Vec<PathBuf> = req
            .paths
            .iter()
            .filter(|s| !s.trim().is_empty())
            .map(|path| shell_path(path))
            .collect();
        let Some(ext) = rf_win::openwith::ext_for_items(&paths) else {
            return Ok(ShellListOpenWithResponse {
                supported: true,
                ext: None,
                apps: Vec::new(),
            });
        };
        let ext_clone = ext.clone();
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let handlers = rf_win::openwith::handlers(&ext_clone);
            let _ = tx.send(handlers);
        });
        let handlers = rx
            .recv_timeout(OPEN_WITH_TIMEOUT)
            .map_err(|_| "读取关联程序超时".to_string())?;
        let apps = handlers
            .into_iter()
            .map(|app| {
                let (icon_data_url, icon_monochrome) = icon_to_dto(app.icon.as_ref());
                ShellOpenWithAppDto {
                    name: app.name,
                    id: app.id,
                    icon_data_url,
                    icon_monochrome,
                }
            })
            .collect();
        Ok(ShellListOpenWithResponse {
            supported: true,
            ext: Some(ext),
            apps,
        })
    }

    pub fn invoke_open_with(
        req: ShellInvokeOpenWithRequest,
    ) -> Result<ShellInvokeSimpleResponse, String> {
        let paths: Vec<PathBuf> = req
            .paths
            .iter()
            .filter(|s| !s.trim().is_empty())
            .map(|path| shell_path(path))
            .collect();
        if paths.is_empty() {
            return Err("缺少目标文件".to_string());
        }
        let ext = req.ext;
        let handler_id = req.handler_id;
        let (tx, rx) = mpsc::channel();
        rf_win::sta::run_menu(move |_| {
            let res = rf_win::openwith::invoke(&ext, &handler_id, &paths)
                .map_err(|e| format!("{e:#}"));
            let _ = tx.send(res);
        });
        rx.recv_timeout(OPEN_WITH_TIMEOUT)
            .map_err(|_| "调用关联程序超时".to_string())??;
        Ok(ShellInvokeSimpleResponse { invoked: true })
    }

    pub fn invoke_verb(req: ShellInvokeVerbRequest) -> Result<ShellInvokeSimpleResponse, String> {
        let target = to_target(req.target_kind, &req.paths, req.dir.as_deref())?;
        let verb = req.verb;
        let screen = match (req.screen_x, req.screen_y) {
            (Some(x), Some(y)) if x != 0 || y != 0 => (x, y),
            _ => resolve_cursor_pos((0, 0)),
        };
        let (tx, rx) = mpsc::channel();
        rf_win::sta::run_menu(move |owner| {
            let res = rf_win::ctxmenu::invoke_verb(owner, &target, &verb, screen)
                .map_err(|e| format!("{e:#}"));
            let _ = tx.send(res);
        });
        rx.recv_timeout(MENU_TIMEOUT)
            .map_err(|_| "执行系统命令超时".to_string())??;
        Ok(ShellInvokeSimpleResponse { invoked: true })
    }

    pub fn clipboard_set_files(
        req: ClipboardSetFilesRequest,
    ) -> Result<ClipboardSetFilesResponse, String> {
        let paths: Vec<PathBuf> = req
            .paths
            .iter()
            .filter(|s| !s.trim().is_empty())
            .map(|path| shell_path(path))
            .collect();
        let kind = match req.mode {
            ClipboardMode::Copy => rf_win::fileops::Transfer::Copy,
            ClipboardMode::Cut => rf_win::fileops::Transfer::Move,
        };
        let (tx, rx) = mpsc::channel();
        rf_win::sta::run_clipboard(move |owner| {
            let res = if paths.is_empty() {
                rf_win::clipboard::clear(owner).map_err(|e| format!("{e:#}"))
            } else {
                rf_win::clipboard::set_files(owner, &paths, kind).map_err(|e| format!("{e:#}"))
            };
            let _ = tx.send(res);
        });
        rx.recv_timeout(CLIPBOARD_TIMEOUT)
            .map_err(|_| "写入系统剪贴板超时".to_string())??;
        Ok(ClipboardSetFilesResponse {
            supported: true,
            ok: true,
        })
    }

    pub fn clipboard_get_files() -> Result<ClipboardGetFilesResponse, String> {
        if !rf_win::clipboard::has_files() {
            return Ok(ClipboardGetFilesResponse {
                supported: true,
                mode: None,
                paths: Vec::new(),
            });
        }
        let (tx, rx) = mpsc::channel();
        rf_win::sta::run_clipboard(move |owner| {
            let res = rf_win::clipboard::get_files(owner).map_err(|e| format!("{e:#}"));
            let _ = tx.send(res);
        });
        let found = rx
            .recv_timeout(CLIPBOARD_TIMEOUT)
            .map_err(|_| "读取系统剪贴板超时".to_string())??;
        match found {
            Some((paths, kind)) => Ok(ClipboardGetFilesResponse {
                supported: true,
                mode: Some(match kind {
                    rf_win::fileops::Transfer::Copy => ClipboardMode::Copy,
                    rf_win::fileops::Transfer::Move => ClipboardMode::Cut,
                }),
                paths: paths
                    .into_iter()
                    .map(|p| p.to_string_lossy().into_owned())
                    .collect(),
            }),
            None => Ok(ClipboardGetFilesResponse {
                supported: true,
                mode: None,
                paths: Vec::new(),
            }),
        }
    }

    pub fn clipboard_has_files() -> Result<ClipboardHasFilesResponse, String> {
        Ok(ClipboardHasFilesResponse {
            supported: true,
            has_files: rf_win::clipboard::has_files(),
            sequence: rf_win::clipboard::sequence(),
        })
    }

    pub fn flush_clipboard_on_exit() {
        rf_win::clipboard::flush_on_exit();
    }
}

#[cfg(not(windows))]
mod win_impl {
    use super::*;

    pub fn build_menu(_req: ShellMenuTargetRequest) -> Result<ShellBuildMenuResponse, String> {
        Ok(ShellBuildMenuResponse {
            supported: false,
            session_id: None,
            items: Vec::new(),
            reason: Some("系统原生右键菜单仅在 Windows 平台可用".to_string()),
        })
    }

    pub fn fill_deferred(_req: ShellFillDeferredRequest) -> Result<ShellFillDeferredResponse, String> {
        Ok(ShellFillDeferredResponse {
            submenus: Vec::new(),
        })
    }

    pub fn invoke_menu(_req: ShellInvokeMenuRequest) -> Result<ShellMenuInvokeResponse, String> {
        Ok(ShellMenuInvokeResponse {
            outcome: ShellMenuOutcome::Dismissed,
            verb: None,
            path: None,
        })
    }

    pub fn release_menu(_req: ShellReleaseMenuRequest) -> Result<ShellReleaseMenuResponse, String> {
        Ok(ShellReleaseMenuResponse { released: false })
    }

    pub fn show_native_menu(
        _req: ShellShowNativeMenuRequest,
    ) -> Result<ShellShowNativeMenuResponse, String> {
        Ok(ShellShowNativeMenuResponse {
            supported: false,
            outcome: ShellMenuOutcome::Dismissed,
            verb: None,
            path: None,
        })
    }

    pub fn list_open_with(
        _req: ShellListOpenWithRequest,
    ) -> Result<ShellListOpenWithResponse, String> {
        Ok(ShellListOpenWithResponse {
            supported: false,
            ext: None,
            apps: Vec::new(),
        })
    }

    pub fn invoke_open_with(
        _req: ShellInvokeOpenWithRequest,
    ) -> Result<ShellInvokeSimpleResponse, String> {
        Ok(ShellInvokeSimpleResponse { invoked: false })
    }

    pub fn invoke_verb(_req: ShellInvokeVerbRequest) -> Result<ShellInvokeSimpleResponse, String> {
        Ok(ShellInvokeSimpleResponse { invoked: false })
    }

    pub fn clipboard_set_files(
        _req: ClipboardSetFilesRequest,
    ) -> Result<ClipboardSetFilesResponse, String> {
        Ok(ClipboardSetFilesResponse {
            supported: false,
            ok: false,
        })
    }

    pub fn clipboard_get_files() -> Result<ClipboardGetFilesResponse, String> {
        Ok(ClipboardGetFilesResponse {
            supported: false,
            mode: None,
            paths: Vec::new(),
        })
    }

    pub fn clipboard_has_files() -> Result<ClipboardHasFilesResponse, String> {
        Ok(ClipboardHasFilesResponse {
            supported: false,
            has_files: false,
            sequence: 0,
        })
    }

    pub fn flush_clipboard_on_exit() {}
}

pub(super) fn build_menu(req: ShellMenuTargetRequest) -> Result<ShellBuildMenuResponse, String> {
    win_impl::build_menu(req)
}

pub(super) fn fill_deferred(
    req: ShellFillDeferredRequest,
) -> Result<ShellFillDeferredResponse, String> {
    win_impl::fill_deferred(req)
}

pub(super) fn invoke_menu(req: ShellInvokeMenuRequest) -> Result<ShellMenuInvokeResponse, String> {
    win_impl::invoke_menu(req)
}

pub(super) fn release_menu(
    req: ShellReleaseMenuRequest,
) -> Result<ShellReleaseMenuResponse, String> {
    win_impl::release_menu(req)
}

pub(super) fn show_native_menu(
    req: ShellShowNativeMenuRequest,
) -> Result<ShellShowNativeMenuResponse, String> {
    win_impl::show_native_menu(req)
}

pub(super) fn list_open_with(
    req: ShellListOpenWithRequest,
) -> Result<ShellListOpenWithResponse, String> {
    win_impl::list_open_with(req)
}

pub(super) fn invoke_open_with(
    req: ShellInvokeOpenWithRequest,
) -> Result<ShellInvokeSimpleResponse, String> {
    win_impl::invoke_open_with(req)
}

pub(super) fn invoke_verb(req: ShellInvokeVerbRequest) -> Result<ShellInvokeSimpleResponse, String> {
    win_impl::invoke_verb(req)
}

pub(super) fn clipboard_set_files(
    req: ClipboardSetFilesRequest,
) -> Result<ClipboardSetFilesResponse, String> {
    win_impl::clipboard_set_files(req)
}

pub(super) fn clipboard_get_files() -> Result<ClipboardGetFilesResponse, String> {
    win_impl::clipboard_get_files()
}

pub(super) fn clipboard_has_files() -> Result<ClipboardHasFilesResponse, String> {
    win_impl::clipboard_has_files()
}

/// Flush OLE shell clipboard data on application exit so copied files remain pasteable.
pub fn flush_clipboard_on_exit() {
    win_impl::flush_clipboard_on_exit();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn builds_shell_menu_for_indexed_png() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Shot 004 中文.png");
        image::RgbaImage::new(2, 2).save(&path).unwrap();
        for indexed in [false, true] {
            let format_path = |p: &std::path::Path| {
                let raw = p.display().to_string();
                if indexed { raw.replace('\\', "/") } else { raw }
            };
            let menu = build_menu(ShellMenuTargetRequest {
                target_kind: ShellMenuTargetKind::Items,
                paths: vec![format_path(&path)],
                dir: Some(format_path(dir.path())),
                extended: false,
            }).unwrap_or_else(|e| panic!("indexed={indexed}: {e}"));
            let session_id = menu.session_id.unwrap();
            release_menu(ShellReleaseMenuRequest { session_id }).unwrap();
            assert!(menu.supported);
        }
    }

    fn leaf(id: u32, label: &str, verb: &str) -> ShellMenuItemDto {
        ShellMenuItemDto {
            id,
            label: label.to_string(),
            hint: None,
            mnemonic: None,
            verb: verb.to_string(),
            icon_data_url: None,
            icon_monochrome: false,
            enabled: true,
            checked: false,
            separator: false,
            children: Vec::new(),
            deferred: None,
        }
    }

    fn sep() -> ShellMenuItemDto {
        ShellMenuItemDto {
            id: 0,
            label: String::new(),
            hint: None,
            mnemonic: None,
            verb: String::new(),
            icon_data_url: None,
            icon_monochrome: false,
            enabled: false,
            checked: false,
            separator: true,
            children: Vec::new(),
            deferred: None,
        }
    }

    #[test]
    fn filters_duplicate_verbs_and_tidies_separators() {
        let mut open_with = leaf(0, "Open with", "");
        open_with.children = vec![leaf(10, "Choose another app", "openas")];

        let raw = vec![
            sep(),
            leaf(1, "Open", "open"),
            leaf(2, "7-Zip", "SevenZip"),
            sep(),
            sep(),
            open_with,
            leaf(3, "Copy", "copy"),
            leaf(4, "Open in Terminal", "{9f156763-7844-4dc4-b2b1-901f640f5155}"),
            sep(),
            leaf(5, "Properties", "properties"),
            sep(),
        ];

        let out = filter_shell_items(raw);
        let labels: Vec<&str> = out
            .iter()
            .map(|i| if i.separator { "-" } else { i.label.as_str() })
            .collect();
        assert_eq!(labels, vec!["7-Zip", "-", "Open in Terminal"]);
    }

    #[test]
    fn encodes_base64_and_bgra_png_data_url() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"FileLane"), "RmlsZUxhbmU=");

        let bgra = vec![
            255, 0, 0, 255, // blue pixel
            0, 255, 0, 128, // semi-transparent green (premultiplied)
        ];
        let url = bgra_to_png_data_url(2, 1, &bgra, false).expect("png data url");
        assert!(url.starts_with("data:image/png;base64,"));
        assert!(bgra_to_png_data_url(2, 1, &[0, 0], false).is_none());
    }

    #[test]
    fn serializes_target_one_and_clipboard_protocol() {
        let req: ShellMenuTargetRequest = serde_json::from_value(serde_json::json!({
            "targetKind": "one",
            "paths": ["C:\\"],
            "dir": "C:\\"
        }))
        .expect("deserialize target one");
        assert_eq!(req.target_kind, ShellMenuTargetKind::One);
        assert_eq!(req.paths, vec!["C:\\"]);

        let clip_req: ClipboardSetFilesRequest = serde_json::from_value(serde_json::json!({
            "paths": ["C:\\a.txt"],
            "mode": "cut"
        }))
        .expect("deserialize clipboard set");
        assert_eq!(clip_req.mode, ClipboardMode::Cut);
        assert_eq!(clip_req.paths, vec!["C:\\a.txt"]);
    }
}
