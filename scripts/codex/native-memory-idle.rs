//! Local-only completed-root extraction. This never resumes or mutates root history.
use crate::{ensure_layout, extensions::seed_extension_instructions, guard, phase1, phase2};
use crate::runtime::MemoryStartupContext;
use codex_core::{NativeMemoryIdlePermit, StateDbHandle, ThreadManager};
use codex_core::config::Config;
use codex_features::Feature;
use codex_login::AuthManager;
use codex_protocol::{MemoryVersion, ThreadId};
use codex_protocol::models::PermissionProfile;
use codex_protocol::protocol::SessionSource;
use std::sync::Arc;

/// Invoked only by the owned app-server administrator, before any root resume.
pub async fn generate_idle(
    manager: Arc<ThreadManager>, auth: Arc<AuthManager>, db: StateDbHandle,
    config: Arc<Config>, thread_id: ThreadId, watermark: &str,
    permissions: PermissionProfile,
) -> anyhow::Result<bool> {
    anyhow::ensure!(!config.ephemeral && config.features.enabled(Feature::MemoryTool)
        && config.memories.generate_memories, "Native memory generation unavailable");
    // A loaded root is never an eligible maintenance target, even when its last
    // visible turn completed. The host must release its real history writer first.
    anyhow::ensure!(manager.get_thread(thread_id).await.is_err(), "Original native root is loaded");
    let metadata=db.get_thread(thread_id).await?.ok_or_else(||anyhow::anyhow!("Original native root unavailable"))?;
    anyhow::ensure!(matches!(metadata.source.as_str(),"vscode"|"cli"|"aglit_native_conversation"|"aglit_mobile")
        && metadata.attached_thread_parent_id.is_none(), "Primary native root required");
    // The idle exception is confined to the original admitted native database;
    // never gather another account/home's outputs from an inherited shared index.
    anyhow::ensure!(config.sqlite.home().canonicalize()?==config.codex_home.as_path().canonicalize()?,
        "Original native memory database required");
    anyhow::ensure!(db.get_thread_memory_mode(thread_id).await?.as_deref()==Some("enabled")
        && metadata.archived_at.is_none(), "Native root memory generation is disabled");
    let now=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?.as_millis() as i64;
    let age=now.saturating_sub(metadata.updated_at.timestamp_millis());
    anyhow::ensure!(age>=config.memories.min_rollout_idle_hours.max(0).saturating_mul(3600000)
        && age<=config.memories.max_rollout_age_days.max(0).saturating_mul(86400000),
        "Original native root is outside memory generation eligibility");
    let permit=NativeMemoryIdlePermit::admit(&config.codex_home, &thread_id.to_string(), watermark,
        config.memories.min_rollout_idle_hours).map_err(anyhow::Error::msg)?;
    anyhow::ensure!(permit.matches_rollout(&metadata.rollout_path), "Original native rollout changed");
    // The ordinary native cross-process writer lock proves that the completed
    // root has no live writer anywhere, without loading/resuming its history.
    let coordinator=Arc::new(codex_rollout::WriterLockCoordinator::new(&config.codex_home));
    let _root_writer=coordinator.acquire(thread_id)?;
    permit.assert_current().map_err(anyhow::Error::msg)?;
    permit.install().map_err(anyhow::Error::msg)?;
    if !guard::rate_limits_ok(&auth,&config).await {return Ok(false);}
    let versions=if config.memories.dual_write && config.memories.version==MemoryVersion::V1 {
        vec![MemoryVersion::V1,MemoryVersion::V2]
    }else{vec![config.memories.version]};
    let mut claimed=false;
    for version in versions {
        NativeMemoryIdlePermit::assert_if_active().map_err(anyhow::Error::msg)?;
        let mut selected=config.as_ref().clone();selected.memories.version=version;
        let selected=Arc::new(selected);
        let context=Arc::new(MemoryStartupContext::new_idle(Arc::clone(&manager),Arc::clone(&auth),
            Arc::clone(&db),thread_id,&selected,SessionSource::Custom("aglit_native_conversation".into())));
        let root=selected.codex_home.join(version.directory_name());
        NativeMemoryIdlePermit::assert_if_active().map_err(anyhow::Error::msg)?;
        ensure_layout(&root).await?;
        seed_extension_instructions(&root).await?;
        phase1::run(Arc::clone(&context),Arc::clone(&selected)).await;
        NativeMemoryIdlePermit::assert_if_active().map_err(anyhow::Error::msg)?;
        claimed|=context.idle_root_claimed();
        // Original phase2 SQL leases/watermarks decide whether consolidation is
        // pending. A successful prior extraction must still retry phase2 after
        // cancellation/failure, even when no new stage1 job is claimed this time.
        phase2::run(context,selected,permissions.clone()).await;
        NativeMemoryIdlePermit::assert_if_active().map_err(anyhow::Error::msg)?;
    }
    Ok(claimed)
}
