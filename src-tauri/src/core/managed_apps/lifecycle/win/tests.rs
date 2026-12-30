//! Real Windows message acceptance using a private named desktop. The fixture
//! never switches the interactive desktop and never launches an actual app.
use super::*;
use crate::core::managed_apps::find_spec;
use crate::core::managed_apps::lifecycle::{configured_policy, set_close_on_exit_at};
use crate::core::managed_tools;
use std::os::windows::{io::AsHandle, process::CommandExt};
use std::{
    ffi::c_void,
    fs,
    mem::zeroed,
    path::Path,
    process::{Child, Command},
    ptr::{null, null_mut},
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    System::Threading::GetCurrentThreadId,
    UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, DispatchMessageW, MSG, PM_REMOVE, PeekMessageW,
        TranslateMessage, WS_OVERLAPPEDWINDOW, WS_VISIBLE,
    },
};

type Desk = *mut c_void;
const ACCESS: u32 = 1 | 2 | 64 | 128; // DESKTOP_{READOBJECTS,CREATEWINDOW,ENUMERATE,WRITEOBJECTS}
#[link(name = "user32")]
unsafe extern "system" {
    fn CreateDesktopW(
        name: *const u16,
        device: *const u16,
        dev_mode: *const c_void,
        flags: u32,
        access: u32,
        attrs: *const c_void,
    ) -> Desk;
    fn OpenDesktopW(name: *const u16, flags: u32, inherit: i32, access: u32) -> Desk;
    fn GetThreadDesktop(thread: u32) -> Desk;
    fn SetThreadDesktop(desk: Desk) -> i32;
    fn CloseDesktop(desk: Desk) -> i32;
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}
struct PrivateDesktop {
    previous: Desk,
    desk: Desk,
}
impl PrivateDesktop {
    fn attach(name: &str, create: bool) -> Self {
        assert!(name.starts_with("FileLane-app-close-"));
        let name_w = wide(name);
        let previous = unsafe { GetThreadDesktop(GetCurrentThreadId()) };
        assert!(!previous.is_null());
        let desk = unsafe {
            if create {
                CreateDesktopW(name_w.as_ptr(), null(), null(), 0, ACCESS, null())
            } else {
                OpenDesktopW(name_w.as_ptr(), 0, 0, ACCESS)
            }
        };
        assert!(
            !desk.is_null(),
            "private desktop: {:?}",
            std::io::Error::last_os_error()
        );
        assert_ne!(
            unsafe { SetThreadDesktop(desk) },
            0,
            "private SetThreadDesktop: {:?}",
            std::io::Error::last_os_error()
        );
        Self { previous, desk }
    }
}
impl Drop for PrivateDesktop {
    fn drop(&mut self) {
        // Restores only this noninteractive worker thread's association, not the user's desktop.
        unsafe {
            SetThreadDesktop(self.previous);
            CloseDesktop(self.desk);
        }
    }
}

const CHILD_TEST: &str = "core::managed_apps::lifecycle::win::tests::private_desktop_child";
fn wait_marker(path: &Path) {
    let limit = Instant::now() + Duration::from_secs(6);
    while !path.is_file() {
        assert!(
            Instant::now() < limit,
            "synthetic fixture marker missing: {path:?}"
        );
        thread::sleep(Duration::from_millis(15));
    }
}

#[test]
#[ignore = "private-desktop synthetic child; only launched by the parent acceptance test"]
fn private_desktop_child() {
    let name = std::env::var("FL_POLICY_FIXTURE_DESKTOP").expect("synthetic desktop");
    let root = std::path::PathBuf::from(
        std::env::var_os("FL_POLICY_FIXTURE_ROOT").expect("synthetic fixture"),
    );
    let canonical = root.canonicalize().unwrap();
    assert_eq!(
        canonical.parent(),
        Some(std::env::temp_dir().canonicalize().unwrap().as_path())
    );
    assert!(
        canonical
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("FileLane-app-close-")
    );
    let tag = std::env::var("FL_POLICY_FIXTURE_TAG").unwrap();
    assert!(
        [
            "enabled", "disabled", "hidden", "stale", "external", "refuse", "hung"
        ]
        .contains(&tag.as_str())
    );
    let _desktop = PrivateDesktop::attach(&name, false);
    if tag == "stale" {
        fs::write(root.join("stale.ready"), "ready").unwrap();
        return;
    }
    let style = WS_OVERLAPPEDWINDOW | if tag == "hidden" { 0 } else { WS_VISIBLE };
    let hwnd = unsafe {
        CreateWindowExW(
            0,
            wide("STATIC").as_ptr(),
            wide("Isolated FileLane acceptance").as_ptr(),
            style,
            10,
            10,
            100,
            80,
            null_mut(),
            null_mut(),
            null_mut(),
            null(),
        )
    };
    assert!(
        !hwnd.is_null(),
        "private window: {:?}",
        std::io::Error::last_os_error()
    );
    fs::write(root.join(format!("{tag}.ready")), "ready").unwrap();
    // Simulate an application whose UI thread hangs. PostMessageW can enqueue
    // the close request without waiting for this independent process.
    if tag == "hung" {
        thread::sleep(Duration::from_secs(8));
        unsafe {
            DestroyWindow(hwnd);
        }
        return;
    }
    // Auto-closes the private window safely even if the parent test fails.
    let end = Instant::now() + Duration::from_secs(8);
    while Instant::now() < end {
        let mut msg: MSG = unsafe { zeroed() };
        while unsafe { PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) } != 0 {
            if msg.message == WM_CLOSE && msg.hwnd == hwnd {
                fs::write(root.join(format!("{tag}.closed")), "normal WM_CLOSE").unwrap();
                if tag != "refuse" {
                    unsafe {
                        DestroyWindow(hwnd);
                    }
                    return;
                }
                // Simulates a real application declining a close or leaving
                // an unsaved-document confirmation open. Never terminate it.
            } else {
                unsafe {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
        }
        thread::sleep(Duration::from_millis(10));
    }
    unsafe {
        DestroyWindow(hwnd);
    }
}

fn child(root: &Path, desktop: &str, tag: &str) -> Child {
    let child = Command::new(std::env::current_exe().unwrap())
        .args(["--ignored", "--exact", CHILD_TEST])
        .env("FL_POLICY_FIXTURE_DESKTOP", desktop)
        .env("FL_POLICY_FIXTURE_ROOT", root)
        .env("FL_POLICY_FIXTURE_TAG", tag)
        .creation_flags(0x08000000) // CREATE_NO_WINDOW (no console or GUI on user's desktop)
        .spawn()
        .unwrap();
    wait_marker(&root.join(format!("{tag}.ready")));
    child
}

#[test]
#[ignore = "requires Windows private desktop support; only launches the synthetic libtest child"]
fn private_desktop_normal_close_is_owned_opt_in_and_nonblocking() {
    thread::spawn(|| {
        let temp = tempfile::Builder::new()
            .prefix("FileLane-app-close-")
            .tempdir()
            .unwrap();
        let root = temp.path();
        let desktop_name = format!("FileLane-app-close-{}", uuid::Uuid::new_v4().simple());
        let _desktop = PrivateDesktop::attach(&desktop_name, true);
        let mut external = child(root, &desktop_name, "external");
        let mut owned = vec![
            OwnedLaunch {
                app_id: "tracedraw".into(),
                child: child(root, &desktop_name, "enabled"),
            },
            OwnedLaunch {
                app_id: "argus".into(),
                child: child(root, &desktop_name, "disabled"),
            },
            OwnedLaunch {
                app_id: "tracedraw".into(),
                child: child(root, &desktop_name, "refuse"),
            },
            OwnedLaunch {
                app_id: "tracedraw".into(),
                child: child(root, &desktop_name, "hidden"),
            },
            OwnedLaunch {
                app_id: "tracedraw".into(),
                child: child(root, &desktop_name, "stale"),
            },
            OwnedLaunch {
                app_id: "tracedraw".into(),
                child: child(root, &desktop_name, "hung"),
            },
        ];
        assert!(owned[4].child.wait().unwrap().success());
        // Also exercise the exact production Windows process-handle identity
        // (including a deliberately mismatched PID), keeping test Child
        // handles separately solely for synthetic cleanup.
        let mut mismatched = VerifiedProcess {
            handle: owned[0].child.as_handle().try_clone_to_owned().unwrap(),
            pid: external.id(),
        };
        assert!(!alive(&mut mismatched));
        assert_eq!(request_close(&mut mismatched), 0);
        let mut verified = owned
            .iter()
            .map(|entry| OwnedLaunch {
                app_id: entry.app_id.clone(),
                child: VerifiedProcess {
                    handle: entry.child.as_handle().try_clone_to_owned().unwrap(),
                    pid: entry.child.id(),
                },
            })
            .collect::<Vec<_>>();
        let cfg = root.join("config.json");
        // Simulate obsolete configuration on a non-collaborative app.
        managed_tools::update_tools_config_at(&cfg, |m| {
            m.insert(
                "appOverrides".into(),
                serde_json::json!({"argus":{"closeOnExit":true}}),
            );
        })
        .unwrap();
        // Change the switch after spawning. False must never close any windows.
        set_close_on_exit_at(&cfg, "tracedraw", true).unwrap();
        set_close_on_exit_at(&cfg, "tracedraw", false).unwrap();
        let config = managed_tools::read_tools_config_at(&cfg);
        assert_eq!(
            close_owned(&mut verified, |id| find_spec(&config, id)
                .is_ok_and(|spec| configured_policy(&config, &spec))),
            0
        );
        set_close_on_exit_at(&cfg, "tracedraw", true).unwrap();
        let config = managed_tools::read_tools_config_at(&cfg);
        let t = Instant::now();
        let posted = close_owned(&mut verified, |id| {
            find_spec(&config, id).is_ok_and(|spec| configured_policy(&config, &spec))
        });
        assert_eq!(posted, 3);
        assert!(
            t.elapsed() < Duration::from_secs(2),
            "close cannot block on the application"
        );
        wait_marker(&root.join("enabled.closed"));
        wait_marker(&root.join("refuse.closed"));
        assert!(alive(&mut owned[1].child));
        assert!(alive(&mut owned[2].child)); // WM_CLOSE declined; no force termination
        assert!(alive(&mut owned[3].child)); // hidden window not touched
        assert!(alive(&mut external)); // untracked process, same binary
        assert!(alive(&mut owned[5].child)); // hung; never forced to exit
        assert!(!root.join("external.closed").exists());
        assert!(!root.join("hidden.closed").exists());
        assert!(!root.join("stale.closed").exists());
        assert!(!root.join("disabled.closed").exists());
        assert!(!root.join("hung.closed").exists());
        // Test fixtures have their own timeout. Production never waits.
        for entry in &mut owned {
            assert!(entry.child.wait().unwrap().success());
        }
        assert!(external.wait().unwrap().success());
    })
    .join()
    .unwrap();
}
