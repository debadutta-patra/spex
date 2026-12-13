//! Desktop equivalent of the server's NMRPipe end-to-end gate: the command
//! functions run `nmrproc.com`, the service broadcasts `fileUpdated` for the
//! open output, and its plane frame carries the new data. Runs only with
//! `SPEX_NMRPIPE=1` (`NMRBASE` defaults to `/softwares/nmrpipe`).

use std::path::{Path, PathBuf};
use std::time::Duration;

use spex_desktop_lib::{open_spectrum, plane_frame, run_job};
use spex_service::files::{PatchPsRequest, patch_ps};
use spex_service::{JobEvent, JobRequest, NmrPipeConfig, ServiceEvent, SpexService};

fn golden(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../fixtures/golden")
        .join(name)
}

async fn run_to_end(service: &SpexService, root: &Path) -> Vec<ServiceEvent> {
    let mut rx = service.subscribe();
    let job = run_job(
        service,
        root,
        JobRequest::Script {
            script_path: "nmrproc.com".into(),
        },
    )
    .unwrap();
    let mut events = Vec::new();
    loop {
        let ev = tokio::time::timeout(Duration::from_secs(60), rx.recv())
            .await
            .unwrap()
            .unwrap();
        let done =
            matches!(&ev, ServiceEvent::Job(u) if u.job_id == job.id && u.event.is_terminal());
        events.push(ev);
        if done {
            return events;
        }
    }
}

#[tokio::test]
async fn nmrproc_job_reloads_the_open_spectrum() {
    if std::env::var("SPEX_NMRPIPE").as_deref() != Ok("1") {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let nmrbase = std::env::var_os("NMRBASE")
        .map(PathBuf::from)
        .unwrap_or_else(|| "/softwares/nmrpipe".into());
    let root = std::env::temp_dir().join(format!("spex-desktop-e2e-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let root = root.canonicalize().unwrap();
    for f in ["nmrproc.com", "2d_hypercomplex.fid"] {
        std::fs::copy(golden(f), root.join(f)).unwrap();
    }
    let service = SpexService::new(Some(NmrPipeConfig::new(nmrbase)));

    let events = run_to_end(&service, &root).await;
    assert!(matches!(
        events.last(),
        Some(ServiceEvent::Job(u)) if u.event == JobEvent::Finished { exit_code: 0 }
    ));
    let meta = open_spectrum(&service, &root, "2d_processed.ft2").unwrap();
    let before = plane_frame(&service, &meta.id, None).unwrap();

    patch_ps(
        &root.join("nmrproc.com"),
        &PatchPsRequest {
            path: "nmrproc.com".into(),
            p0: 90.0,
            p1: 0.0,
            dim: 0,
            text: None,
            write: true,
        },
    )
    .unwrap();
    let events = run_to_end(&service, &root).await;
    let update = events
        .iter()
        .find_map(|e| match e {
            ServiceEvent::FileUpdated(u) => Some(u),
            _ => None,
        })
        .expect("fileUpdated");
    assert_eq!(update.spectrum_ids, vec![meta.id.clone()]);
    let after = plane_frame(&service, &meta.id, None).unwrap();
    assert_ne!(after, before);
    let _ = std::fs::remove_dir_all(root);
}
