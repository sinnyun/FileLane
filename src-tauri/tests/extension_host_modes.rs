#![cfg(all(windows, feature = "plugin-extension-host"))]

//! Live Windows backend acceptance of externally built report extension packages.
//! The media modes are separately covered by extension_host_runtime.rs.

use filelane_lib::{build_headless_kernel,core::{BackendKernel,AssetMediaRegistry}};
use serde_json::{json,Value};
use std::{fs,io::{Read,Write},path::{Path,PathBuf},sync::Arc,time::{Duration,Instant}};
use sha2::{Digest,Sha256};

const INSTALL:&str="extension-host:install";
const ENABLE:&str="extension-host:set-enabled";
const UNINSTALL:&str="extension-host:uninstall";
const TOOL:&str="extension-host:run-tool";
const INSPECT:&str="extension-host:inspect";
const JOBS:&str="extension-host:list-background";
const CONFIGURE:&str="extension-host:configure-background";
const RUN_BG:&str="extension-host:run-background";
const CANCEL:&str="extension-host:cancel-task";
const PREVIEW:&str="extension-host:render-preview";

async fn invoke(k:&BackendKernel,command:&str,payload:Value)->Value {
    k.bridge().invoke(command,payload).await.unwrap_or_else(|e|panic!("{command}: {e}"))
}

async fn spawn_kernel(root:&Path)->Arc<BackendKernel> {
    let _=tracing_subscriber::fmt().with_max_level(tracing::Level::WARN).with_test_writer().try_init();
    let k=build_headless_kernel(root.join("cache"),root.join("config")).await.unwrap();
    assert!(k.enabled_plugin_ids().iter().any(|id|id=="extension_host"),"extension kernel failed to initialize");
    k
}

fn env_zip(var:&str)->PathBuf {
    let p=PathBuf::from(std::env::var_os(var).unwrap_or_else(||panic!("set {var} to a real independently packaged SDK ZIP")));
    assert!(p.is_file(),"missing ZIP: {}",p.display());p
}

fn manifest(path:&Path)->Value {
    let mut zip=zip::ZipArchive::new(fs::File::open(path).unwrap()).unwrap();
    let mut entry=zip.by_name("manifest.json").unwrap();
    let mut bytes=vec![];entry.read_to_end(&mut bytes).unwrap();serde_json::from_slice(&bytes).unwrap()
}

fn cap(m:&Value,kind:&str)->String {
    let c=m["capabilities"].as_array().unwrap().iter().find(|c|c["kind"]==kind).unwrap_or_else(||panic!("fixture missing {kind}: {m}"));
    c["id"].as_str().unwrap_or(kind).to_string()
}

fn group<'a>(result:&'a Value,id:&str,cap_id:&str)->&'a Value {
    result["groups"].as_array().unwrap().iter().find(|g|g["extensionId"]==id&&g["capabilityId"]==cap_id).unwrap_or_else(||panic!("missing inspector {id}/{cap_id}: {result}"))
}

fn report(value:&Value)->Vec<Value> {
    assert!(value["error"].is_null(),"extension result error: {value}");
    let fields=value["report"]["fields"].as_array().unwrap_or_else(||panic!("missing actual report: {value}"));
    assert!(!fields.is_empty(),"extension returned no meaningful fields");fields.clone()
}

async fn install(k:&BackendKernel,p:&Path)->Value {
    let installed=invoke(k,INSTALL,json!({"path":p})).await;
    assert_eq!(installed["enabled"],false,"new package must not automatically grant execution permission");
    let id=installed["manifest"]["id"].as_str().unwrap();
    let activated=invoke(k,ENABLE,json!({"id":id,"enabled":true})).await;
    assert_eq!(activated["active"],true,"unable to activate package: {activated}");activated
}

async fn configure(k:&BackendKernel,id:&str,cap_id:&str,path:&Path,enabled:bool,trigger:&str)->Value {
    invoke(k,CONFIGURE,json!({"id":id,"capabilityId":cap_id,"enabled":enabled,"paths":[path],"intervalSeconds":10,"trigger":trigger})).await
}

fn find_job(list:&Value,id:&str,cap_id:&str)->Option<Value>{
    list["jobs"].as_array()?.iter().find(|j|j["extensionId"]==id&&j["capabilityId"]==cap_id).cloned()
}

async fn wait_job(k:&BackendKernel,id:&str,cap_id:&str,limit:Duration,done:impl Fn(&Value)->bool)->Value {
    tokio::time::timeout(limit,async{
        loop {
            let list=invoke(k,JOBS,json!({})).await;
            if let Some(job)=find_job(&list,id,cap_id){if done(&job){break job;}}
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
    }).await.unwrap_or_else(|_|panic!("background job {id}/{cap_id} did not reach expected condition"))
}

fn elapsed_ms(instant:Instant)->f64{instant.elapsed().as_secs_f64()*1000.0}
fn timing(samples:&[f64])->Value {
    let mut t=samples.to_vec();t.sort_by(|a,b|a.total_cmp(b));
    let p95=((t.len()as f64*0.95).ceil()as usize).saturating_sub(1).min(t.len()-1);
    json!({"count":t.len(),"minMs":t[0],"medianMs":t[t.len()/2],"p95Ms":t[p95],"maxMs":t[t.len()-1]})
}

#[cfg(windows)]
fn host_cpu_ms()->f64 {
    use windows_sys::Win32::{Foundation::FILETIME,System::Threading::{GetCurrentProcess,GetProcessTimes}};
    let mut a=FILETIME::default();let mut b=FILETIME::default();let mut kernel=FILETIME::default();let mut user=FILETIME::default();
    assert_ne!(unsafe{GetProcessTimes(GetCurrentProcess(),&mut a,&mut b,&mut kernel,&mut user)},0);
    fn n(t:FILETIME)->u64{(u64::from(t.dwHighDateTime)<<32)|u64::from(t.dwLowDateTime)}
    (n(kernel)+n(user))as f64/10_000.0
}

fn write_wav(path:&Path){
    let samples:Vec<i16>=(0..1600).map(|n|if(n/37)%2==0{12000}else{-12000}).collect();
    let data_bytes=(samples.len()*2)as u32;let mut data=b"RIFF".to_vec();data.extend((36+data_bytes).to_le_bytes());data.extend(b"WAVEfmt ");data.extend(16u32.to_le_bytes());data.extend(1u16.to_le_bytes());data.extend(1u16.to_le_bytes());data.extend(8000u32.to_le_bytes());data.extend(16000u32.to_le_bytes());data.extend(2u16.to_le_bytes());data.extend(16u16.to_le_bytes());data.extend(b"data");data.extend(data_bytes.to_le_bytes());for s in samples{data.extend(s.to_le_bytes());}fs::write(path,data).unwrap();
}

async fn waveform_and_media_benchmark(k:&BackendKernel,root:&Path)->Option<Value>{
    let wav_zip=std::env::var_os("FILELANE_EXTENSION_TEST_WAVEFORM_ZIP").filter(|v|!v.is_empty()).map(PathBuf::from)?;
    let wav=manifest(&wav_zip);let wav_id=wav["id"].as_str().unwrap();let wav_inspect=cap(&wav,"inspector");
    install(k,&wav_zip).await;
    let mut cold=vec![];let mut warm=vec![];
    for n in 0..8 {
        let src=root.join(format!("waveform-{n}.wav"));write_wav(&src);let bytes=fs::read(&src).unwrap();
        let t=Instant::now();let first=invoke(k,PREVIEW,json!({"path":src,"maxSize":128})).await;cold.push(elapsed_ms(t));
        let output=Path::new(first["path"].as_str().expect("WAV preview must render PNG"));let png=image::open(output).unwrap();assert!(png.width()>0&&png.height()>0&&png.width()<=128&&png.height()<=128);
        let t=Instant::now();let next=invoke(k,PREVIEW,json!({"path":src,"maxSize":128})).await;warm.push(elapsed_ms(t));assert_eq!(first["path"],next["path"]);
        assert_eq!(fs::read(&src).unwrap(),bytes);
        if n==0{
            let result=invoke(k,INSPECT,json!({"path":src,"requestId":"waveform-metadata"})).await;let fields=report(group(&result,wav_id,&wav_inspect));
            assert!(fields.iter().any(|f|f["value"].as_u64()==Some(8000)||f["value"].as_str().is_some_and(|v|v.contains("8000"))),"WAV sample rate missing: {fields:?}");
            let media=k.ctx().try_service::<AssetMediaRegistry>().unwrap();let provider=media.resolve_thumb_provider("wav").expect("independent WAV thumbnail provider");
            assert!(provider.id().contains(wav_id));let raw=provider.generate(&src,128).unwrap();assert!(raw.width>0&&raw.height>0);
            let tool_id=cap(&wav,"tool");let levels=invoke(k,TOOL,json!({"id":wav_id,"capabilityId":tool_id,"paths":[src],"requestId":"waveform-levels"})).await;
            let levels=report(&levels);assert!(levels.iter().any(|f|f["label"]=="峰值"&&!f["value"].is_null()));assert!(levels.iter().any(|f|f["label"]=="RMS"&&!f["value"].is_null()));
            println!("REAL_WAVEFORM_REPORT {}",json!(fields));
        }
    }
    invoke(k,UNINSTALL,json!({"id":wav_id})).await;
    Some(json!({"waveformColdPreview":timing(&cold),"waveformCacheHit":timing(&warm)}))
}

/// Verifies both independent report bundles using real worker execution and the production kernel.
/// Run with explicit ZIP paths from the external SDK repo, not in a real user vault.
#[tokio::test]
#[ignore="requires two independently built v2 report SDK ZIPs and ordinary Windows token"]
async fn real_tool_inspector_and_background_modes_with_cache_and_performance() {
    let paths=[env_zip("FILELANE_EXTENSION_TEST_REPORT1_ZIP"),env_zip("FILELANE_EXTENSION_TEST_REPORT2_ZIP")];
    let m=[manifest(&paths[0]),manifest(&paths[1])];
    let ids:[String;2]=std::array::from_fn(|i|m[i]["id"].as_str().unwrap().to_string());
    let tc:[String;2]=std::array::from_fn(|i|cap(&m[i],"tool"));
    let ic:[String;2]=std::array::from_fn(|i|cap(&m[i],"inspector"));
    let bc:[String;2]=std::array::from_fn(|i|cap(&m[i],"background"));
    let root=tempfile::tempdir().unwrap();let started=Instant::now();let k=spawn_kernel(root.path()).await;let boot_ms=elapsed_ms(started);
    let fixture=root.path().join("中文 source.txt");let original=b"alpha beta\nalpha gamma\n";fs::write(&fixture,original).unwrap();
    let empty=invoke(&k,INSPECT,json!({"path":fixture,"requestId":"baseline-inspect"})).await;
    assert!(empty["groups"].as_array().unwrap().is_empty());
    let mut install_ms=vec![];
    for p in &paths {let now=Instant::now();install(&k,p).await;install_ms.push(elapsed_ms(now));}

    let mut tools=vec![];
    for i in 0..2 {
        let started=Instant::now();let run=invoke(&k,TOOL,json!({"id":ids[i],"capabilityId":tc[i],"paths":[fixture],"requestId":format!("tool-{i}")})).await;
        tools.push(elapsed_ms(started));assert_eq!(run["extensionId"],ids[i]);assert_eq!(run["capabilityId"],tc[i]);
        let fields=report(&run);println!("REAL_TOOL_REPORT {} {}",ids[i],json!(fields));
        assert!(fields.iter().any(|f| !f["value"].is_null()),"report was empty or all null");
        if ids[i].contains("text-lens") {assert!(fields.iter().any(|f| f["value"].as_u64()==Some(4)||f["value"].as_str()==Some("4")),"expected four words: {fields:?}");}
        if ids[i].contains("file-integrity") {let expected=format!("{:x}",Sha256::digest(original));assert!(fields.iter().any(|f|f["value"].as_str().is_some_and(|v|v.to_ascii_lowercase().contains(&expected))),"actual SHA256 absent: {fields:?}");}
        assert!(k.bridge().invoke(TOOL,json!({"id":ids[i],"capabilityId":tc[i],"paths":[],"requestId":format!("empty-{i}")})).await.is_err());
        assert!(k.bridge().invoke(TOOL,json!({"id":ids[i],"capabilityId":"not-a-real-capability","paths":[fixture],"requestId":format!("wrong-{i}")})).await.is_err());
    }
    assert_eq!(fs::read(&fixture).unwrap(),original);

    // A second tool capability of the independently delivered integrity extension must be
    // selected explicitly. Validate both matching and mismatching reports without overwriting
    // either the original file or its checksum sidecar.
    let integrity=ids.iter().find(|id|id.contains("file-integrity")).expect("integrity package");
    let sidecar=root.path().join("checksum.sha256");
    let checksum=format!("{:x}  {}\n",Sha256::digest(original),fixture.file_name().unwrap().to_string_lossy());
    fs::write(&sidecar,&checksum).unwrap();
    let good=invoke(&k,TOOL,json!({"id":integrity,"capabilityId":"verify-sha256","paths":[fixture,sidecar],"requestId":"checksum-good"})).await;
    assert!(report(&good).iter().any(|f|f["label"]=="校验一致"&&f["value"]==true));
    assert!(k.bridge().invoke(TOOL,json!({"id":integrity,"paths":[fixture],"requestId":"ambiguous-tool"})).await.is_err());
    assert_eq!(fs::read(&sidecar).unwrap(),checksum.as_bytes());assert_eq!(fs::read(&fixture).unwrap(),original);

    let text_lens=ids.iter().find(|id|id.contains("text-lens")).expect("text package");
    let json_source=root.path().join("结构.json");fs::write(&json_source,br#"{"a":1,"b":[2,3]}"#).unwrap();
    let structured=invoke(&k,INSPECT,json!({"path":json_source,"requestId":"json-structure"})).await;
    let fields=report(group(&structured,text_lens,"json-structure"));
    assert!(fields.iter().any(|f|f["label"]=="根项目数"&&f["value"]==2));
    assert!(fields.iter().any(|f|f["label"]=="JSON 有效"&&f["value"]==true));

    let inspect=invoke(&k,INSPECT,json!({"path":fixture,"requestId":"first-inspect"})).await;
    for i in 0..2 {
        let g=group(&inspect,&ids[i],&ic[i]);assert_eq!(g["cached"],false);
        println!("REAL_INSPECTOR_REPORT {} {}",ids[i],json!(report(g)));
    }
    let repeated=invoke(&k,INSPECT,json!({"path":fixture,"requestId":"repeat-inspect"})).await;
    for i in 0..2 {
        let a=group(&inspect,&ids[i],&ic[i]);let b=group(&repeated,&ids[i],&ic[i]);
        assert_eq!(b["cached"],true);assert_eq!(report(a),report(b));
    }
    fs::write(&fixture,b"alpha beta\nalpha gamma\nnew word\n").unwrap();
    let mismatched=invoke(&k,TOOL,json!({"id":integrity,"capabilityId":"verify-sha256","paths":[fixture,sidecar],"requestId":"checksum-changed"})).await;
    assert!(report(&mismatched).iter().any(|f|f["label"]=="校验一致"&&f["value"]==false));
    assert_eq!(fs::read(&sidecar).unwrap(),checksum.as_bytes());
    let changed=invoke(&k,INSPECT,json!({"path":fixture,"requestId":"changed-inspect"})).await;
    for i in 0..2 {let new=group(&changed,&ids[i],&ic[i]);assert_eq!(new["cached"],false);assert_ne!(report(group(&inspect,&ids[i],&ic[i])),report(new),"source change did not produce fresh report");}

    // Cold inspection of each newly seen document versus identical source cache hit.
    let mut cold=vec![];let mut warm=vec![];
    for n in 0..8 {
        let p=root.path().join(format!("measure-{n}.txt"));fs::write(&p,format!("fixture {n}\n{}", "word ".repeat(4096))).unwrap();
        let now=Instant::now();let first=invoke(&k,INSPECT,json!({"path":p,"requestId":format!("cold-{n}")})).await;cold.push(elapsed_ms(now));
        let now=Instant::now();let again=invoke(&k,INSPECT,json!({"path":p,"requestId":format!("warm-{n}")})).await;warm.push(elapsed_ms(now));
        for i in 0..2 {assert_eq!(group(&first,&ids[i],&ic[i])["cached"],false);assert_eq!(group(&again,&ids[i],&ic[i])["cached"],true);}
    }
    let media_metrics=waveform_and_media_benchmark(&k,root.path()).await;

    // Background plugins start disabled. An explicit manual run is observable, as is scheduled and source-change startup.
    let initial=invoke(&k,JOBS,json!({})).await;
    for i in 0..2 {if let Some(j)=find_job(&initial,&ids[i],&bc[i]) {assert_ne!(j["enabled"],true);assert_ne!(j["running"],true);}}
    let bad= k.bridge().invoke(CONFIGURE,json!({"id":ids[0],"capabilityId":bc[0],"enabled":true,"paths":[fixture],"intervalSeconds":1,"trigger":"interval"})).await;
    assert!(bad.is_err(),"job accepted interval below documented minimum");
    let mut bg_start=vec![];let mut before=vec![];
    for i in 0..2 {
        let job=configure(&k,&ids[i],&bc[i],&fixture,true,"manual").await;assert_eq!(job["enabled"],true);
        let now=Instant::now();let _=invoke(&k,RUN_BG,json!({"id":ids[i],"capabilityId":bc[i],"requestId":format!("manual-{i}")})).await;
        let done=wait_job(&k,&ids[i],&bc[i],Duration::from_secs(20),|j|j["running"]==false&&j["lastReport"].is_object()).await;
        bg_start.push(elapsed_ms(now));assert!(done["error"].is_null(),"manual background failed: {done}");
        assert!(!done["lastReport"]["fields"].as_array().unwrap().is_empty());before.push(done["lastRunAt"].clone());
        println!("REAL_BACKGROUND_REPORT {} {}",ids[i],done["lastReport"]);
    }
    let _=configure(&k,&ids[0],&bc[0],&fixture,true,"interval").await;
    let _=configure(&k,&ids[1],&bc[1],&fixture,true,"on_change").await;
    // Give on_change registration time to establish its baseline before changing the real source.
    tokio::time::sleep(Duration::from_millis(850)).await;
    fs::write(&fixture,b"source update for background scheduler\nsecond line\n").unwrap();
    let a=wait_job(&k,&ids[0],&bc[0],Duration::from_secs(28),|j|j["running"]==false&&!j["lastRunAt"].is_null()&&j["lastRunAt"]!=before[0]&&j["lastReport"].is_object()).await;
    let b=wait_job(&k,&ids[1],&bc[1],Duration::from_secs(28),|j|j["running"]==false&&!j["lastRunAt"].is_null()&&j["lastRunAt"]!=before[1]&&j["lastReport"].is_object()).await;
    assert!(a["error"].is_null()&&b["error"].is_null());
    for i in 0..2 {let paused=configure(&k,&ids[i],&bc[i],&fixture,false,"manual").await;assert_eq!(paused["enabled"],false);assert_eq!(paused["running"],false);}
    let cpu0=host_cpu_ms();let t0=Instant::now();tokio::time::sleep(Duration::from_secs(2)).await;let idle=elapsed_ms(t0);let idle_cpu=host_cpu_ms()-cpu0;

    // Restart the whole ephemeral host, not just its frontend. Saved configuration, report,
    // path binding and paused state must survive without enabling an unconfigured job.
    k.shutdown().await;
    let k=spawn_kernel(root.path()).await;
    let persisted=invoke(&k,JOBS,json!({})).await;
    for i in 0..2 {
        let job=find_job(&persisted,&ids[i],&bc[i]).expect("saved job absent after host restart");
        assert_eq!(job["enabled"],false);assert_eq!(job["running"],false);
        assert_eq!(job["paths"],json!([fixture]));assert!(job["lastReport"].is_object());
    }

    // A separately released report extension can add a capability without changing or rebuilding
    // this host. The package still requires explicit opt-in to the updated executable.
    if let Some(path)=std::env::var_os("FILELANE_EXTENSION_TEST_REPORT_UPDATE_ZIP").filter(|v|!v.is_empty()){
        let updated=install(&k,&PathBuf::from(path)).await;
        assert_eq!(updated["manifest"]["id"],text_lens.as_str());
        let result=invoke(&k,INSPECT,json!({"path":fixture,"requestId":"independent-v2-update"})).await;
        assert!(!report(group(&result,text_lens,"text-quality")).is_empty());
        assert_eq!(group(&result,text_lens,"text-quality")["cached"],false);
    }

    // Toggle/cleanup cannot continue to expose a disabled inspector or background task.
    let paused=invoke(&k,JOBS,json!({})).await;assert!(paused["jobs"].as_array().unwrap().iter().all(|j|j["enabled"]==false||!ids.iter().any(|id|j["extensionId"]==id.as_str())));
    invoke(&k,ENABLE,json!({"id":ids[0],"enabled":false})).await;
    let one=invoke(&k,INSPECT,json!({"path":fixture,"requestId":"after-disable"})).await;
    assert!(!one["groups"].as_array().unwrap().iter().any(|g|g["extensionId"]==ids[0]));
    assert!(k.bridge().invoke(TOOL,json!({"id":ids[0],"capabilityId":tc[0],"paths":[fixture],"requestId":"disabled-tool"})).await.is_err());
    for id in &ids {invoke(&k,UNINSTALL,json!({"id":id})).await;}
    let none=invoke(&k,INSPECT,json!({"path":fixture,"requestId":"uninstalled-inspect"})).await;assert!(none["groups"].as_array().unwrap().is_empty());
    assert!(invoke(&k,JOBS,json!({})).await["jobs"].as_array().unwrap().iter().all(|j|!ids.iter().any(|id|j["extensionId"]==id.as_str())));
    let cpu0=host_cpu_ms();let t0=Instant::now();tokio::time::sleep(Duration::from_secs(2)).await;let stopped=elapsed_ms(t0);let stopped_cpu=host_cpu_ms()-cpu0;
    // The report-only SDK has no output target; source and all siblings remain unchanged except the test's own updates.
    assert_eq!(fs::read(&fixture).unwrap(),b"source update for background scheduler\nsecond line\n");
    println!("EXTENSION_MODE_METRICS_JSON {}",json!({"bootMs":boot_ms,"installAndEnableMs":install_ms,"toolColdMs":tools,"inspectCold":timing(&cold),"inspectCacheHit":timing(&warm),"manualBackgroundMs":bg_start,"media":media_metrics,"pausedHostIdle":{"wallMs":idle,"processCpuMs":idle_cpu},"uninstalledHostIdle":{"wallMs":stopped,"processCpuMs":stopped_cpu}}));
    k.shutdown().await;
}

fn build_probe(root:&Path)->(String,PathBuf) {
    let name=format!("fl-mode-{}.exe",&uuid::Uuid::new_v4().simple().to_string()[..8]);
    let rust=root.join("probe.rs");let exe=root.join(&name);
    fs::write(&rust,r##"
        use std::{io::Read,time::{SystemTime,UNIX_EPOCH,Duration}};
        fn main(){
            let mut s=String::new();std::io::stdin().read_to_string(&mut s).unwrap();
            if !s.contains("\"protocolVersion\":2"){std::process::exit(13)}
            if s.contains("\"operation\":\"inspector\""){
                if s.contains("malformed.flmode"){
                    println!(r#"{{"ok":true,"report":{{"fields":[{{"label":"malformed","value":{{"nested":true}}}}]}}}}"#);
                    return
                }
                if s.contains("slow.flmode"){std::thread::sleep(Duration::from_millis(1800));}
                let n=SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
                println!(r#"{{"ok":true,"report":{{"fields":[{{"label":"execution timestamp","value":"{}"}}]}}}}"#,n);
                return
            }
            std::thread::sleep(Duration::from_secs(120));
        }
    "##).unwrap();
    let out=std::process::Command::new("rustc").args(["--edition=2024","-o"]).arg(&exe).arg(&rust).output().unwrap();
    assert!(out.status.success(),"fixture compile: {}",String::from_utf8_lossy(&out.stderr));
    let manifest=json!({"schemaVersion":1,"id":"io.filelane.test.mode-probe","name":"Mode probe","version":"1.0.0","worker":{"entry":format!("bin/{name}"),"protocolVersion":2},"capabilities":[
        {"kind":"tool","id":"probe-tool","label":"Probe tool","extensions":["flmode"]},
        {"kind":"inspector","id":"probe-inspect","label":"Probe inspector","extensions":["flmode"]},
        {"kind":"background","id":"probe-background","label":"Probe background","extensions":["flmode"]},
        {"kind":"background","id":"probe-alternate","label":"Probe alternate","extensions":["flmode"]}
    ]});
    let package=root.join("mode-probe.zip");let mut zip=zip::ZipWriter::new(fs::File::create(&package).unwrap());
    zip.start_file("manifest.json",zip::write::SimpleFileOptions::default()).unwrap();zip.write_all(&serde_json::to_vec(&manifest).unwrap()).unwrap();
    zip.start_file(format!("bin/{name}"),zip::write::SimpleFileOptions::default()).unwrap();zip.write_all(&fs::read(exe).unwrap()).unwrap();zip.finish().unwrap();(name,package)
}

fn running(name:&str)->bool {
    let out=std::process::Command::new("tasklist").args(["/NH","/FO","CSV","/FI",&format!("IMAGENAME eq {name}")]).output().unwrap();
    assert!(out.status.success(),"tasklist failed: {}",String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).contains(name)
}

async fn wait_process(name:&str,desired:bool){
    tokio::time::timeout(Duration::from_secs(5),async{while running(name)!=desired{tokio::time::sleep(Duration::from_millis(80)).await;}}).await.unwrap_or_else(|_|panic!("worker {name} did not reach running={desired}"));
}

#[tokio::test]
#[ignore="requires native Rust toolchain and ordinary Windows token"]
async fn v2_probe_observes_bounded_queue_duplicate_ids_cache_timeout_and_cleanup(){
    let root=tempfile::tempdir().unwrap();let (name,package)=build_probe(root.path());let k=spawn_kernel(root.path()).await;
    let source=root.path().join("input.flmode");fs::write(&source,b"a").unwrap();let id="io.filelane.test.mode-probe";
    install(&k,&package).await;
    let first=invoke(&k,INSPECT,json!({"path":source,"requestId":"probe-inspect-a"})).await;
    let first=group(&first,id,"probe-inspect");assert_eq!(first["cached"],false);let output=report(first);
    let cached=invoke(&k,INSPECT,json!({"path":source,"requestId":"probe-inspect-b"})).await;let cached=group(&cached,id,"probe-inspect");
    assert_eq!(cached["cached"],true);assert_eq!(output,report(cached),"cache claimed hit but worker timestamp changed");
    fs::write(&source,b"source changed").unwrap();let changed=invoke(&k,INSPECT,json!({"path":source,"requestId":"probe-inspect-c"})).await;let changed=group(&changed,id,"probe-inspect");assert_eq!(changed["cached"],false);assert_ne!(output,report(changed));

    let malformed=root.path().join("malformed.flmode");fs::write(&malformed,b"bad report").unwrap();
    for n in 0..2 {let bad=invoke(&k,INSPECT,json!({"path":malformed,"requestId":format!("bad-report-{n}")})).await;let bad=group(&bad,id,"probe-inspect");assert!(bad["report"].is_null());assert!(bad["error"].as_str().is_some_and(|e|!e.is_empty()));assert_eq!(bad["cached"],false);}
    let single=root.path().join("cold-simultaneous.flmode");fs::write(&single,b"concurrent cold request").unwrap();
    let (a,b)=tokio::join!(invoke(&k,INSPECT,json!({"path":single,"requestId":"same-cold-1"})),invoke(&k,INSPECT,json!({"path":single,"requestId":"same-cold-2"})));
    let a=group(&a,id,"probe-inspect");let b=group(&b,id,"probe-inspect");
    assert_ne!(a["cached"],b["cached"],"two concurrent identical requests must share one actual execution");assert_eq!(report(a),report(b));
    let slow=root.path().join("slow.flmode");fs::write(&slow,b"before").unwrap();let clone=k.clone();let req=json!({"path":slow,"requestId":"slow-source"});
    let slow_job=tokio::spawn(async move{clone.bridge().invoke(INSPECT,req).await});wait_process(&name,true).await;fs::write(&slow,b"source changed during worker").unwrap();
    let stale=tokio::time::timeout(Duration::from_secs(5),slow_job).await.unwrap().unwrap();
    assert!(stale.as_ref().is_err()||stale.as_ref().unwrap()["groups"].as_array().unwrap().iter().all(|g|g["report"].is_null()),"stale inspector output falsely succeeded: {stale:?}");
    let fresh=invoke(&k,INSPECT,json!({"path":slow,"requestId":"slow-fresh"})).await;assert_eq!(group(&fresh,id,"probe-inspect")["cached"],false);assert!(!report(group(&fresh,id,"probe-inspect")).is_empty());

    // A real hung worker must reject duplicate request identity and excess concurrent requests.
    let run=lambda_tool(k.clone(),source.clone(),"occupied".to_string());
    wait_process(&name,true).await;
    assert!(k.bridge().invoke(TOOL,json!({"id":id,"capabilityId":"probe-tool","paths":[source],"requestId":"occupied"})).await.is_err(),"duplicate live requestId overwrote the original task");
    let mut runs=vec![];for i in 0..6{let token=format!("overload-{i}");runs.push((token.clone(),lambda_tool(k.clone(),source.clone(),token)));}
    tokio::time::sleep(Duration::from_millis(700)).await;
    let early=runs.iter().filter(|(_,t)|t.is_finished()).count();assert!(early>=1,"foreground queue admitted unlimited tasks");
    let cancellation=invoke(&k,CANCEL,json!({"requestId":"occupied"})).await;assert_eq!(cancellation["cancelled"],true);
    for (token,_) in &runs{let _=invoke(&k,CANCEL,json!({"requestId":token})).await;}
    let first=tokio::time::timeout(Duration::from_secs(6),run).await.expect("original canceled task stayed alive").unwrap();assert!(first.is_err());
    for (_,t) in runs{let result=tokio::time::timeout(Duration::from_secs(6),t).await.expect("queued task missed cancellation").unwrap();assert!(result.is_err());}
    wait_process(&name,false).await;

    // Simulate a caller dropping its future (window closure, navigation or canceled IPC).
    // The runtime must reap its actual native worker even without an explicit cancel command.
    let dropped=lambda_tool(k.clone(),source.clone(),"caller-dropped".to_string());wait_process(&name,true).await;
    dropped.abort();assert!(dropped.await.unwrap_err().is_cancelled());wait_process(&name,false).await;

    // Non-media timeout must terminate the actual process, not merely time out a frontend promise.
    let t=Instant::now();let failed=tokio::time::timeout(Duration::from_secs(25),k.bridge().invoke(TOOL,json!({"id":id,"capabilityId":"probe-tool","paths":[source],"requestId":"v2-timeout"}))).await.expect("v2 timeout missing");
    assert!(failed.is_err());let timeout_ms=elapsed_ms(t);assert!(timeout_ms>=8_000.0,"worker never reached timeout: {failed:?}");wait_process(&name,false).await;

    // Two configured background modes compete for one genuinely running background slot.
    configure(&k,id,"probe-background",&source,true,"manual").await;configure(&k,id,"probe-alternate",&source,true,"manual").await;
    let clone=k.clone();let b1=tokio::spawn(async move{clone.bridge().invoke(RUN_BG,json!({"id":id,"capabilityId":"probe-background","requestId":"bg-held"})).await});
    wait_process(&name,true).await;
    let clone=k.clone();let b2=tokio::spawn(async move{clone.bridge().invoke(RUN_BG,json!({"id":id,"capabilityId":"probe-alternate","requestId":"bg-other"})).await});
    tokio::time::sleep(Duration::from_millis(400)).await;
    let list=invoke(&k,JOBS,json!({})).await;let running_count=list["jobs"].as_array().unwrap().iter().filter(|j|j["running"]==true).count();assert!(running_count<=1,"background execution is not bounded: {list}");
    let pause=configure(&k,id,"probe-background",&source,false,"manual").await;assert_eq!(pause["running"],false);assert_eq!(pause["enabled"],false);let _=invoke(&k,CANCEL,json!({"requestId":"bg-other"})).await;
    let _=configure(&k,id,"probe-alternate",&source,false,"manual").await;
    let _=tokio::time::timeout(Duration::from_secs(6),b1).await.expect("paused bg does not release wait");let _=tokio::time::timeout(Duration::from_secs(6),b2).await.expect("second bg does not release wait");wait_process(&name,false).await;

    configure(&k,id,"probe-background",&source,true,"manual").await;
    let clone=k.clone();let dropped=tokio::spawn(async move{clone.bridge().invoke(RUN_BG,json!({"id":id,"capabilityId":"probe-background","requestId":"bg-caller-dropped"})).await});
    wait_process(&name,true).await;dropped.abort();assert!(dropped.await.unwrap_err().is_cancelled());wait_process(&name,false).await;
    let done=wait_job(&k,id,"probe-background",Duration::from_secs(5),|j|j["running"]==false).await;
    assert!(done["error"].as_str().is_some_and(|error|!error.is_empty()));
    configure(&k,id,"probe-background",&source,false,"manual").await;

    // Native host stop must also stop a running v2 worker and reject stale responses.
    let running_tool=lambda_tool(k.clone(),source.clone(),"host-stop".to_string());wait_process(&name,true).await;
    let t=Instant::now();assert!(k.disable_plugin("extension_host").await.unwrap());let shutdown_ms=elapsed_ms(t);
    let finished=tokio::time::timeout(Duration::from_secs(6),running_tool).await.expect("host stop did not release request").unwrap();assert!(finished.is_err());wait_process(&name,false).await;
    assert!(!k.bridge().registered_commands().iter().any(|name|name.starts_with("extension-host:")));
    assert_eq!(fs::read(source).unwrap(),b"source changed");
    println!("EXTENSION_MODE_PROBE_JSON {}",json!({"overloadEarlyRejections":early,"parallelRequestsTested":7,"v2TimeoutMs":timeout_ms,"hostDisableMs":shutdown_ms,"backgroundMaxRunningObserved":running_count,"workerProcessesRemaining":0}));k.shutdown().await;
}

fn lambda_tool(k:Arc<BackendKernel>,source:PathBuf,token:String)->tokio::task::JoinHandle<Result<Value,String>>{
    tokio::spawn(async move{k.bridge().invoke(TOOL,json!({"id":"io.filelane.test.mode-probe","capabilityId":"probe-tool","paths":[source],"requestId":token})).await})
}
