use super::*;
use crate::core::{
    BackendKernel, NoopQuickAccessProvider, NoopQuickLookController, PLUGINS_CONFIG_FILENAME,
    register_host_commands,
};
use crate::shared::protocol::commands;
use cordis::{Context, Plugin, PreparedPlugin};
use serde_json::json;
use std::{
    borrow::Cow,
    convert::Infallible,
    sync::{Arc, Barrier},
};
use tempfile::tempdir;

#[test]
fn nonexistent_file_is_default_without_a_write_but_unreadable_file_is_an_error() {
    let tmp = tempdir().unwrap();
    let p = tmp.path().join(PLUGINS_CONFIG_FILENAME);
    assert!(read(&p).unwrap().frontend.is_empty());
    assert!(!p.exists());
    fs::create_dir(&p).unwrap(); // read error, not NotFound, on Windows and Unix
    assert!(read(&p).unwrap_err().contains("读取失败"));
    assert!(patch_toggle(&p, true, "x", true).is_err());
    assert!(p.is_dir());
}

#[test]
fn malformed_schema_and_future_versions_are_not_rewritten_even_by_restore() {
    let tmp = tempdir().unwrap();
    let p = tmp.path().join(PLUGINS_CONFIG_FILENAME);
    let cfg = read(&p).unwrap();
    for bad in [
        r#"{"version":"#,
        r#"{"version":1,"frontend":[],"backend":{}}"#,
        r#"{"version":2,"frontend":{},"backend":{}}"#,
    ] {
        fs::write(&p, bad).unwrap();
        assert!(read(&p).is_err());
        assert!(patch_toggle(&p, false, "x", true).is_err());
        assert!(replace(&p, &cfg).is_err());
        assert_eq!(fs::read(&p).unwrap(), bad.as_bytes());
    }
}

#[test]
fn parallel_patches_preserve_each_switch_and_forward_compatible_fields() {
    let tmp = tempdir().unwrap();
    let p = tmp.path().join(PLUGINS_CONFIG_FILENAME);
    fs::write(&p, br#"{"version":1,"future":{"a":1},"frontend":{"probe":{"enabled":true,"note":"keep"}},"backend":{}}"#).unwrap();
    let barrier = Arc::new(Barrier::new(8));
    std::thread::scope(|s| {
        for i in 0..8 {
            let (p, barrier) = (&p, Arc::clone(&barrier));
            s.spawn(move || {
                barrier.wait();
                patch_toggle(p, i % 2 == 0, &format!("plugin-{i}"), i % 3 == 0).unwrap();
            });
        }
    });
    patch_toggle(&p, true, "probe", false).unwrap();
    let cfg = value(&p).unwrap();
    assert_eq!(cfg["future"], json!({"a":1}));
    assert_eq!(
        cfg["frontend"]["probe"],
        json!({"enabled":false,"note":"keep"})
    );
    for i in 0..8 {
        assert_eq!(
            cfg[if i % 2 == 0 { "frontend" } else { "backend" }][format!("plugin-{i}")]["enabled"],
            i % 3 == 0
        );
    }
}

// A real Cordis fiber and BridgeRegistry entry points, with no business plugins
// or user directories. A lock-path write failure must undo the runtime toggle.
struct Probe;
impl Plugin for Probe {
    type Config = ();
    type Input = ();
    type PrepareError = Infallible;
    type ApplyError = Infallible;
    fn name(&self) -> Cow<'_, str> {
        Cow::Borrowed("probe")
    }
    fn inject(&self) -> cordis::InjectSpec {
        cordis::InjectSpec::none()
    }
    fn prepare(&self, _: ()) -> Result<(), Infallible> {
        Ok(())
    }
    async fn apply(&self, _: Context, _: &()) -> Result<(), Infallible> {
        Ok(())
    }
}

fn register_probe(kernel: &BackendKernel) {
    kernel.register_plugin_factory(
        "probe",
        Arc::new(|ctx| {
            let ctx = ctx.clone();
            Box::pin(async move {
                ctx.spawn(PreparedPlugin::from_input(Probe, ()))
                    .await
                    .map_err(|err| err.to_string())
            })
        }),
    );
}

#[tokio::test]
async fn settings_ipc_preserves_both_sides_restores_explicitly_and_rolls_back_on_write_error() {
    let tmp = tempdir().unwrap();
    let cfg_dir = tmp.path().join("config");
    let kernel = Arc::new(BackendKernel::new(tmp.path().join("cache"), cfg_dir.clone()).unwrap());
    register_host_commands(
        kernel.clone(),
        Arc::new(NoopQuickLookController),
        Arc::new(NoopQuickAccessProvider),
    );
    register_probe(&kernel);
    let ipc = kernel.bridge();
    let file = cfg_dir.join(PLUGINS_CONFIG_FILENAME);
    let imported = json!({"version":1,"frontend":{"source":{"enabled":true}},"backend":{"old":{"enabled":false}}});
    ipc.invoke(
        commands::HOST_WRITE_PLUGINS_CONFIG,
        json!({"config":imported}),
    )
    .await
    .unwrap();
    ipc.invoke(
        commands::HOST_SET_BACKEND_PLUGIN,
        json!({"pluginId":"probe","enabled":true}),
    )
    .await
    .unwrap();
    ipc.invoke(
        commands::HOST_WRITE_PLUGINS_CONFIG,
        json!({"frontendToggle":{"pluginId":"source","enabled":false}}),
    )
    .await
    .unwrap();
    let persisted = ipc
        .invoke(commands::HOST_READ_PLUGINS_CONFIG, Value::Null)
        .await
        .unwrap();
    assert_eq!(
        persisted,
        json!({"version":1,"frontend":{"source":{"enabled":false}},"backend":{"probe":{"enabled":true},"old":{"enabled":false}}})
    );
    assert_eq!(value(&file).unwrap(), persisted);
    let original = fs::read(&file).unwrap();
    // A second host really boots the persisted file; merely enumerating/booting
    // must not rewrite it. It does not share the first kernel's in-memory state.
    let cold = BackendKernel::new(tmp.path().join("cache2"), cfg_dir.clone()).unwrap();
    register_probe(&cold);
    cold.boot_configured_plugins().await.unwrap();
    assert_eq!(cold.enabled_plugin_ids(), vec!["probe"]);
    cold.shutdown().await;
    assert_eq!(fs::read(&file).unwrap(), original);
    assert!(
        ipc.invoke(
            commands::HOST_SET_BACKEND_PLUGIN,
            json!({"pluginId":"old","enabled":true})
        )
        .await
        .is_err()
    );
    assert_eq!(fs::read(&file).unwrap(), original);
    let gate = cfg_dir.join("plugins-config.lock");
    fs::remove_file(&gate).unwrap();
    fs::create_dir(&gate).unwrap(); // controlled, portable IO failure
    assert!(
        ipc.invoke(
            commands::HOST_SET_BACKEND_PLUGIN,
            json!({"pluginId":"probe","enabled":false})
        )
        .await
        .is_err()
    );
    let info = ipc
        .invoke(commands::HOST_GET_INFO, Value::Null)
        .await
        .unwrap();
    assert_eq!(info["enabledBackendPlugins"], json!(["probe"]));
    assert_eq!(info["registeredBackendPlugins"], json!(["probe"]));
    assert_eq!(fs::read(&file).unwrap(), original);
    assert!(
        ipc.invoke(
            commands::HOST_WRITE_PLUGINS_CONFIG,
            json!({"frontendToggle":{"pluginId":"source","enabled":true}})
        )
        .await
        .is_err()
    );
    assert_eq!(fs::read(&file).unwrap(), original);
    fs::remove_dir(&gate).unwrap();
    ipc.invoke(
        commands::HOST_WRITE_PLUGINS_CONFIG,
        json!({"config":imported}),
    )
    .await
    .unwrap();
    assert_eq!(value(&file).unwrap(), imported);
    kernel.shutdown().await;
}

#[tokio::test]
async fn earlier_boot_snapshot_cannot_reenable_a_plugin_the_user_disabled_before_its_turn() {
    use tokio::sync::Notify;
    use tokio::time::{Duration, timeout};
    let tmp = tempdir().unwrap();
    let k =
        Arc::new(BackendKernel::new(tmp.path().join("cache"), tmp.path().join("config")).unwrap());
    register_host_commands(
        k.clone(),
        Arc::new(NoopQuickLookController),
        Arc::new(NoopQuickAccessProvider),
    );
    register_probe(&k);
    let entered = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    k.register_plugin_factory(
        "a-slow-first",
        Arc::new({
            let (entered, release) = (entered.clone(), release.clone());
            move |ctx| {
                let (ctx, entered, release) = (ctx.clone(), entered.clone(), release.clone());
                Box::pin(async move {
                    entered.notify_one();
                    release.notified().await;
                    ctx.spawn(PreparedPlugin::from_input(Probe, ()))
                        .await
                        .map_err(|e| e.to_string())
                })
            }
        }),
    );
    let boot = tokio::spawn({
        let k = k.clone();
        async move { k.boot_configured_plugins().await }
    });
    timeout(Duration::from_secs(5), entered.notified())
        .await
        .unwrap();
    // This must finish even while another ID's startup is blocked.
    timeout(
        Duration::from_secs(5),
        k.bridge().invoke(
            commands::HOST_SET_BACKEND_PLUGIN,
            json!({"pluginId":"probe","enabled":false}),
        ),
    )
    .await
    .unwrap()
    .unwrap();
    release.notify_one();
    timeout(Duration::from_secs(5), boot)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(k.enabled_plugin_ids(), vec!["a-slow-first"]);
    assert!(!k.read_plugins_config().unwrap().backend["probe"].enabled);
    k.shutdown().await;
}
