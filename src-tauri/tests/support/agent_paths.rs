// Fixtures use temporary homes, never the developer's repository.
pub fn path(relative: &str) -> String {
    if cfg!(debug_assertions) || option_env!("HATECUT_DEV_WORKSPACE").is_some() {
        relative
            .replacen(
                ".local/share/podcast-desktop/agent",
                ".local/share/podcast-desktop/agent-dev",
                1,
            )
            .replacen(
                ".agents",
                ".local/share/podcast-desktop/dev-workspace/.agents",
                1,
            )
            .replacen("skills/podcast-edit", "skills/podcast-edit-dev", 1)
    } else {
        relative.to_owned()
    }
}
