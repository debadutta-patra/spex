//! Shared by the live NMRPipe gates: plans a Phase 3 job and runs it through
//! the job service, as both apps do.

use std::path::{Path, PathBuf};

use spex_service::{
    JobEvent, NmrPipeConfig, QuantPlan, QuantRequest, ResolvedJob, ServiceEvent, SpexService,
};

/// The service on the local NMRPipe, or `None` without `SPEX_NMRPIPE=1`.
pub fn live_service() -> Option<SpexService> {
    if std::env::var("SPEX_NMRPIPE").as_deref() != Ok("1") {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return None;
    }
    let nmrbase = std::env::var("SPEX_NMRBASE").unwrap_or_else(|_| "/softwares/nmrpipe".into());
    let bintype = std::env::var("SPEX_NMRBINTYPE").unwrap_or_else(|_| "linux239_64".into());
    Some(SpexService::new(Some(NmrPipeConfig {
        nmrbase: PathBuf::from(nmrbase),
        bintype,
    })))
}

pub fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("spex-gate-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// Plans `req` (its paths are relative to `root`) and runs the job.
pub async fn run(service: &SpexService, root: &Path, req: serde_json::Value) -> QuantPlan {
    let req: QuantRequest = serde_json::from_value(req).unwrap();
    let inputs: Vec<PathBuf> = req.inputs().iter().map(|p| root.join(p)).collect();
    let out = root.join(req.out_dir());
    let plan = service.quant_plan(&req, &inputs, &out).expect("plan");
    let mut events = service.subscribe();
    let job = service
        .jobs()
        .prepare(ResolvedJob::Text {
            text: plan.text.clone(),
            cwd: out,
        })
        .expect("prepare");
    let info = service.jobs().start(job).expect("start");
    let mut log = String::new();
    loop {
        if let ServiceEvent::Job(u) = events.recv().await.expect("event")
            && u.job_id == info.id
        {
            if let JobEvent::Log { line, .. } = &u.event {
                log.push_str(line);
                log.push('\n');
            }
            if u.event.is_terminal() {
                assert_eq!(
                    u.event,
                    JobEvent::Finished { exit_code: 0 },
                    "{}\n{log}",
                    plan.text
                );
                break;
            }
        }
    }
    for o in plan.outputs.iter().filter(|o| !o.contains('%')) {
        assert!(root.join(o).is_file(), "{o} was not written\n{log}");
    }
    plan
}
