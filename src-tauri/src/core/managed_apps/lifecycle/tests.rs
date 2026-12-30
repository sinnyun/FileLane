use super::*;
use crate::core::managed_apps::{builtin_catalog, read_overrides_from};
use std::fs;

#[test]
fn exit_policy_defaults_and_persists_without_replacing_other_config() {
    let tmp = tempfile::tempdir().unwrap();
    let cfg = tmp.path().join("config.json");
    managed_tools::update_tools_config_at(&cfg, |map| {
        map.insert("mirrorPrefix".into(), json!("https://example.invalid/"));
        map.insert("customZpaqPath".into(), json!("old value"));
        map.insert(
            CONFIG_KEY_APP_OVERRIDES.into(),
            json!({
                "tracedraw":{"installedVersion":"1.2","customPath":"old exe","futureSetting":123},
                "winc":{"closeOnExit":true}
            }),
        );
    })
    .unwrap();
    let before = managed_tools::read_tools_config_at(&cfg);
    let spec = find_spec(&before, "tracedraw").unwrap();
    assert!(!configured_policy(&before, &spec));
    assert!(!read_overrides_from(&before)["tracedraw"].close_on_exit);
    #[cfg(windows)]
    {
        set_close_on_exit_at(&cfg, "tracedraw", true).unwrap();
        let saved = managed_tools::read_tools_config_at(&cfg);
        assert!(configured_policy(&saved, &spec));
        assert!(read_overrides_from(&saved)["tracedraw"].close_on_exit);
        assert!(!configured_policy(
            &saved,
            &find_spec(&saved, "winc").unwrap()
        ));
        assert_eq!(saved["mirrorPrefix"], before["mirrorPrefix"]);
        assert_eq!(
            saved[CONFIG_KEY_APP_OVERRIDES]["tracedraw"]["futureSetting"],
            123
        );
        assert_eq!(
            saved[CONFIG_KEY_APP_OVERRIDES]["tracedraw"]["installedVersion"],
            "1.2"
        );
        set_close_on_exit_at(&cfg, "tracedraw", false).unwrap();
        // Simulate another tool configuration write after toggling.
        managed_tools::update_tools_config_at(&cfg, |map| {
            map.insert("storageDir".into(), json!("new value"));
        })
        .unwrap();
        let latest = managed_tools::read_tools_config_at(&cfg);
        assert!(!configured_policy(&latest, &spec));
        assert_eq!(
            latest[CONFIG_KEY_APP_OVERRIDES]["tracedraw"]["closeOnExit"],
            false
        );
    }
}
#[test]
fn no_policy_for_independent_software_engine_driver_or_unknown_app() {
    let tmp = tempfile::tempdir().unwrap();
    let cfg = tmp.path().join("config.json");
    for id in [
        "zpaqfranz",
        "winfsp",
        "winc",
        "argus",
        "zed",
        "quicklook",
        "does-not-exist",
    ] {
        assert!(set_close_on_exit_at(&cfg, id, true).is_err(), "{id}");
        assert!(!cfg.exists());
    }
    let config =
        json!({"appOverrides":{"winfsp":{"closeOnExit":true},"zpaqfranz":{"closeOnExit":true}}})
            .as_object()
            .unwrap()
            .clone();
    for id in ["zpaqfranz", "winfsp"] {
        let spec = find_spec(&config, id).unwrap();
        assert!(!supports_policy(&spec));
        assert!(!configured_policy(&config, &spec));
    }
}
#[test]
fn lifecycle_categories_are_declared_by_integration() {
    let builtin = builtin_catalog();
    assert_eq!(
        builtin
            .iter()
            .filter(|s| lifecycle_kind(s) == LifecycleKind::Collaborative)
            .map(|s| s.id.as_str())
            .collect::<Vec<_>>(),
        ["tracedraw"]
    );
    assert_eq!(
        builtin
            .iter()
            .filter(|s| lifecycle_kind(s) == LifecycleKind::Internal)
            .map(|s| s.id.as_str())
            .collect::<Vec<_>>(),
        ["zpaqfranz", "winfsp"]
    );
    assert_eq!(
        builtin
            .iter()
            .filter(|s| lifecycle_kind(s) == LifecycleKind::Independent)
            .count(),
        builtin.len() - 3
    );
}
#[test]
fn skip_installation_and_other_maintenance_entries() {
    for path in [
        "setup.exe",
        "thing-Installer.exe",
        "unins000.exe",
        "updater.exe",
        "client_crashpad.exe",
        "_installers/a/b/abc.exe",
        "archive.msi",
        "cmd.bat",
        "winfsp.dll",
    ] {
        assert!(!desktop_entry(Path::new(path)), "{path}");
    }
    assert!(desktop_entry(Path::new("folder/TraceDraw.EXE")));
}

#[test]
#[ignore = "isolated UI acceptance bridge (not actual applications/settings)"]
fn temporary_app_manager_policy_bridge() {
    use crate::core::managed_apps::ManagedAppsRequest;
    let root = std::path::PathBuf::from(std::env::var_os("FL_APP_POLICY_TMP").unwrap());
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
            .starts_with("FileLane-app-policy-")
    );
    let input_path = root.join("input.json");
    assert_eq!(
        input_path.canonicalize().unwrap().parent(),
        Some(canonical.as_path())
    );
    let input: ManagedAppsRequest = serde_json::from_slice(&fs::read(input_path).unwrap()).unwrap();
    let cfg = root.join("config.json");
    if cfg.exists() {
        assert_eq!(
            cfg.canonicalize().unwrap().parent(),
            Some(canonical.as_path())
        );
    }
    let result = match input.action.as_str() {
        "status" => Ok(()),
        "setCloseOnExit" => {
            set_close_on_exit_at(&cfg, &input.app_id.unwrap(), input.close_on_exit.unwrap())
        }
        _ => panic!("unsupported fixture operation"),
    };
    let value = match result {
        Ok(()) => {
            let config = managed_tools::read_tools_config_at(&cfg);
            json!({"apps":builtin_catalog().into_iter().map(|spec| json!({
                "appId": spec.id, "closeOnExit":configured_policy(&config,&spec),
                "closeOnExitSupported":supports_policy(&spec), "lifecycleKind":lifecycle_kind(&spec)
            })).collect::<Vec<_>>()})
        }
        Err(e) => json!({"error":e}),
    };
    let mut output = tempfile::NamedTempFile::new_in(&canonical).unwrap();
    serde_json::to_writer(&mut output, &value).unwrap();
    output.persist(root.join("result.json")).unwrap();
}
