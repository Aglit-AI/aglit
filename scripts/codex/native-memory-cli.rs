//! Owned CLI administration. These actions are never model-facing tools.
pub fn run() -> anyhow::Result<bool> {
    codex_core::pin_native_memory_owner();
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if (args.len() == 1 && args[0] == "memories")
        || (args.len() == 2 && args[0] == "memories" && args[1] == "--help") {
        println!("aglit-codex memories share\n  Bind original global Codex memories to the current signed-in Aglit account.\naglit-codex memories validate <owned-artifact-directory>\n  Grant a ten-minute, owner-bound, native reader validation lease.\nAll regular Codex commands use the owned patched harness; stock codex is unchanged.");
        return Ok(true);
    }
    let share = args.len() == 1 && args[0] == "--share-global-memories"
        || args.len() == 2 && args[0] == "memories" && args[1] == "share";
    if share {
        tokio::runtime::Builder::new_current_thread().enable_all().build()?
            .block_on(codex_core::adopt_global_memory_sharing()).map_err(anyhow::Error::msg)?;
        println!("Global Codex memories are shared with the original signed-in Aglit account.");
        return Ok(true);
    }
    let validation = if args.len() == 2 && args[0] == "--validate-memory-harness" {
        args[1].to_str()
    } else if args.len() == 3 && args[0] == "memories" && args[1] == "validate" {
        args[2].to_str()
    } else { None };
    if let Some(directory) = validation {
        tokio::runtime::Builder::new_current_thread().enable_all().build()?
            .block_on(codex_core::validate_native_memory_harness(directory.to_string())).map_err(anyhow::Error::msg)?;
        println!("Native reader validation is active for ten minutes on this Aglit account and profile. Normal harness adoption is unchanged.");
        return Ok(true);
    }
    Ok(false)
}
