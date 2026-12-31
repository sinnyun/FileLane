//! Wry registers the WebView children that exist at creation time. Cover the
//! browser-process children created or reparented later (tauri-apps/wry#1639).
//! Never revoke Wry's targets or tell Explorer to move/delete the originals.
use std::cell::{Cell, RefCell};
use tauri::{AppHandle, Emitter};
use windows::{
    Win32::{
        Foundation::{DRAGDROP_E_ALREADYREGISTERED, HWND, LPARAM, LRESULT, POINT, POINTL, WPARAM},
        Graphics::Gdi::ScreenToClient,
        System::{
            Com::{DVASPECT_CONTENT, FORMATETC, IDataObject, TYMED_HGLOBAL},
            Ole::{
                CF_HDROP, DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_NONE, IDropTarget,
                IDropTarget_Impl, OleInitialize, OleUninitialize, RegisterDragDrop,
                ReleaseStgMedium, RevokeDragDrop,
            },
            SystemServices::MODIFIERKEYS_FLAGS,
        },
        UI::{
            Accessibility::{HWINEVENTHOOK, SetWinEventHook, UnhookWinEvent},
            Shell::{
                DefSubclassProc, DragQueryFileW, HDROP, RemoveWindowSubclass, SetWindowSubclass,
            },
            WindowsAndMessaging::{
                EVENT_OBJECT_CREATE, EVENT_OBJECT_PARENTCHANGE, EnumChildWindows,
                GetWindowThreadProcessId, IsChild, WINEVENT_OUTOFCONTEXT, WM_DESTROY,
            },
        },
    },
    core::{BOOL, Ref, Result, implement},
};

pub struct Apartment(std::marker::PhantomData<*mut ()>);
pub fn initialize() -> Option<Apartment> {
    // Must precede creation of the main WebView, on its message-pump thread.
    match unsafe { OleInitialize(None) } {
        Ok(()) => Some(Apartment(std::marker::PhantomData)),
        Err(error) => {
            tracing::warn!(%error, "file drop OLE initialization failed");
            None
        }
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { OleUninitialize() };
    }
}

struct Watch {
    main: HWND,
    pid: u32,
    target: IDropTarget,
    registered: Vec<HWND>,
    hooks: Vec<HWINEVENTHOOK>,
}
thread_local! {
    static WATCH: RefCell<Option<Watch>> = const { RefCell::new(None) };
}

impl Drop for Watch {
    fn drop(&mut self) {
        unsafe {
            for hook in self.hooks.drain(..) {
                let _ = UnhookWinEvent(hook);
            }
            for hwnd in self.registered.drain(..) {
                if hwnd == self.main || IsChild(self.main, hwnd).as_bool() {
                    let _ = RevokeDragDrop(hwnd);
                }
            }
        }
    }
}

unsafe extern "system" fn cleanup(
    hwnd: HWND,
    msg: u32,
    w: WPARAM,
    l: LPARAM,
    id: usize,
    _: usize,
) -> LRESULT {
    unsafe {
        if msg == WM_DESTROY {
            let _ = RemoveWindowSubclass(hwnd, Some(cleanup), id);
            WATCH.with(|state| {
                if let Ok(mut slot) = state.try_borrow_mut() {
                    slot.take();
                }
            });
        }
        DefSubclassProc(hwnd, msg, w, l)
    }
}

unsafe extern "system" fn changed(
    _: HWINEVENTHOOK,
    _: u32,
    hwnd: HWND,
    object: i32,
    _: i32,
    _: u32,
    _: u32,
) {
    if object == 0 {
        scan(Some(hwnd));
    }
}

pub fn watch(main: HWND, pid: u32, app: AppHandle) {
    // The hooks run out of context on this UI thread, restricted to our WebView2
    // process. Install before enumerating so a late render child cannot be missed.
    unsafe {
        if !SetWindowSubclass(main, Some(cleanup), 1, 0).as_bool() {
            return;
        }
        let mut hooks = Vec::new();
        if pid != 0 {
            for event in [EVENT_OBJECT_CREATE, EVENT_OBJECT_PARENTCHANGE] {
                let hook = SetWinEventHook(
                    event,
                    event,
                    None,
                    Some(changed),
                    pid,
                    0,
                    WINEVENT_OUTOFCONTEXT,
                );
                if !hook.is_invalid() {
                    hooks.push(hook);
                }
            }
        }
        let target: IDropTarget = FileTarget {
            main,
            app: app.clone(),
            active: Cell::new(false),
        }
        .into();
        WATCH.with(|state| {
            if let Ok(mut slot) = state.try_borrow_mut() {
                *slot = Some(Watch {
                    main,
                    pid,
                    target,
                    registered: Vec::new(),
                    hooks,
                });
            }
        });
    }
    scan(None);
    // WebView2 may release its provisional target after navigation completes.
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(600)).await;
        let _ = app.run_on_main_thread(|| scan(None));
    });
}

fn scan(changed: Option<HWND>) {
    unsafe extern "system" fn collect(hwnd: HWND, param: LPARAM) -> BOOL {
        // EnumChildWindows is synchronous. The vector lives until it returns.
        unsafe { (*(param.0 as *mut Vec<HWND>)).push(hwnd) };
        BOOL(1)
    }
    WATCH.with(|state| unsafe {
        // RegisterDragDrop may pump messages and re-enter this callback.
        let Ok(mut slot) = state.try_borrow_mut() else {
            return;
        };
        let Some(watch) = slot.as_mut() else { return };
        let main = watch.main;
        if changed.is_some_and(|child| !IsChild(main, child).as_bool()) {
            return;
        }
        let mut handles = vec![main];
        let _ = EnumChildWindows(
            Some(main),
            Some(collect),
            LPARAM(std::ptr::addr_of_mut!(handles) as isize),
        );
        let owner = GetWindowThreadProcessId(main, None);
        watch.registered.retain(|hwnd| handles.contains(hwnd));
        for hwnd in handles {
            let mut process = 0;
            let thread = GetWindowThreadProcessId(hwnd, Some(&mut process));
            if thread == 0 || (thread != owner && process != watch.pid) {
                continue;
            }
            if hwnd != main && !IsChild(main, hwnd).as_bool() {
                continue;
            }
            match RegisterDragDrop(hwnd, &watch.target) {
                Ok(()) => {
                    if !watch.registered.contains(&hwnd) {
                        watch.registered.push(hwnd);
                    }
                }
                Err(e) if e.code() == DRAGDROP_E_ALREADYREGISTERED => {}
                Err(error) => tracing::warn!(%error, "failed to register file drop target"),
            }
        }
    });
}

fn format() -> FORMATETC {
    FORMATETC {
        cfFormat: CF_HDROP.0,
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed: TYMED_HGLOBAL.0 as u32,
        ..Default::default()
    }
}

pub(super) fn paths(data: &IDataObject) -> Result<Vec<String>> {
    // Only materialize the source on release. Release the entire STGMEDIUM,
    // including a possible custom release object owned by the source.
    unsafe {
        let mut medium = data.GetData(&format())?;
        let hdrop = HDROP(medium.u.hGlobal.0);
        let paths = (0..DragQueryFileW(hdrop, u32::MAX, None))
            .filter_map(|i| {
                let len = DragQueryFileW(hdrop, i, None) as usize;
                let mut buf = vec![0; len + 1];
                let n = DragQueryFileW(hdrop, i, Some(&mut buf)) as usize;
                (n > 0 && n == len)
                    .then(|| String::from_utf16(&buf[..n]).ok())
                    .flatten()
            })
            .collect();
        ReleaseStgMedium(&mut medium);
        Ok(paths)
    }
}

#[implement(IDropTarget)]
struct FileTarget {
    main: HWND,
    app: AppHandle,
    active: Cell<bool>,
}

impl FileTarget {
    fn send(&self, event: &str, pt: &POINTL, paths: &[String]) -> bool {
        let mut p = POINT { x: pt.x, y: pt.y };
        if !unsafe { ScreenToClient(self.main, &mut p) }.as_bool() {
            return false;
        }
        // Same main-window contract and physical coordinates as Wry. A single
        // OLE target owns the gesture, so there is no second JS subscription.
        self.app
            .emit_to(
                "main",
                event,
                serde_json::json!({
                    "paths": paths, "position": {"x": p.x, "y": p.y}
                }),
            )
            .is_ok()
    }
}

#[allow(non_snake_case)]
impl IDropTarget_Impl for FileTarget_Impl {
    fn DragEnter(
        &self,
        data: Ref<IDataObject>,
        _: MODIFIERKEYS_FLAGS,
        pt: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> Result<()> {
        let accept = unsafe { (*effect & DROPEFFECT_COPY) != DROPEFFECT_NONE }
            && data
                .as_ref()
                .is_some_and(|d| unsafe { d.QueryGetData(&format()).is_ok() })
            && self.send("tauri://drag-enter", pt, &[]);
        self.active.set(accept);
        unsafe {
            *effect = if accept {
                DROPEFFECT_COPY
            } else {
                DROPEFFECT_NONE
            }
        };
        Ok(())
    }
    fn DragOver(&self, _: MODIFIERKEYS_FLAGS, pt: &POINTL, effect: *mut DROPEFFECT) -> Result<()> {
        let accept = self.active.get() && self.send("tauri://drag-over", pt, &[]);
        unsafe {
            *effect = if accept {
                DROPEFFECT_COPY
            } else {
                DROPEFFECT_NONE
            }
        };
        Ok(())
    }
    fn DragLeave(&self) -> Result<()> {
        if self.active.replace(false) {
            let _ = self.app.emit_to("main", "tauri://drag-leave", ());
        }
        Ok(())
    }
    fn Drop(
        &self,
        data: Ref<IDataObject>,
        _: MODIFIERKEYS_FLAGS,
        pt: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> Result<()> {
        let accepted = self.active.get()
            && data
                .as_ref()
                .and_then(|d| paths(d).ok())
                .is_some_and(|files| {
                    !files.is_empty() && self.send("tauri://drag-drop", pt, &files)
                });
        unsafe {
            *effect = if accepted {
                DROPEFFECT_COPY
            } else {
                DROPEFFECT_NONE
            }
        };
        if accepted {
            tracing::debug!("WebView2 supplemental OLE target accepted file drop");
            self.active.set(false);
        } else {
            self.DragLeave()?;
        }
        Ok(())
    }
}
