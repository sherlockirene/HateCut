//! Allowlisted accounting and cleanup for a single distributed app.
use super::{
    selection::{Row, Target},
    *,
};

fn components(home: &Path, id: &str) -> PathBuf {
    home.join("Library/Application Support")
        .join(id)
        .join("components")
}

pub(super) fn check_action(scope: Option<&str>, op: &str) -> Result<()> {
    if scope.is_some() && !matches!(op, "inspect" | "clean" | "downloads") {
        return Err(Error::new(
            "STORAGE_SCOPE",
            "此版本不提供全量重置、卸载或清空模型。请在「模型与组件」管理模型。",
        ));
    }
    Ok(())
}

pub(super) fn run(home: &Path, id: &str, op: &str, apply: bool) -> Result<Value> {
    check_action(Some(id), op)?;
    match op {
        "inspect" if !apply => selection::select(
            home,
            Some(id),
            None,
            String::new(),
            op,
            false,
            vec![],
            vec![],
            None,
            None,
            &mut None,
        )
        .map(|r| r.0),
        "downloads" => optional::downloads(&components(home, id), apply),
        _ => Err(Error::new(
            "STORAGE_ARGUMENT",
            "请指定 inspect 或 downloads。",
        )),
    }
}

fn measured(paths: &[PathBuf], seen: &mut HashSet<(u64, u64)>) -> Result<u64> {
    paths.iter().try_fold(0, |bytes, p| {
        check(p)?;
        Ok(bytes + size(p, seen)?)
    })
}

pub(super) fn inventory(
    home: &Path,
    id: &str,
    namespace: Option<&str>,
    known: &[String],
) -> Result<(Vec<Row>, u64, u64)> {
    let library = home.join("Library");
    let support = library.join("Application Support").join(id);
    let installed = components(home, id);
    let cache = library.join("Caches").join(id);
    let network_cache = cache.join("WebKit/NetworkCache");
    let mut seen = HashSet::new();
    let mut rows = optional::rows(&installed, false)?;
    for row in &mut rows {
        row.bytes = measured(&row.paths, &mut seen)?;
    }

    let mut fixed =
        |paths: Vec<PathBuf>, key: &str, name: &str, note: &str| -> Result<Option<Row>> {
            let bytes = measured(&paths, &mut seen)?;
            Ok((bytes > 0).then(|| Row::info(key, name, note, paths, bytes)))
        };
    if let Some(row) = fixed(
        vec![network_cache.clone()],
        &format!("disk:{id}"),
        "界面磁盘缓存",
        if namespace == Some(id) {
            "重新加载界面资源，保留工程、最近项目和设置。"
        } else {
            "无法确认当前窗口的数据仓；仅展示，不清理。"
        },
    )? {
        let disk = Target::Disk(id.into(), Stamp::new(&network_cache)?);
        rows.push(if namespace == Some(id) {
            row.offer(disk)
        } else {
            row
        });
    }
    for (path, key, name, note) in [
        (
            installed,
            "components",
            "组件安装数据",
            "模型清单、激活记录和未识别组件。通过「模型与组件」管理。",
        ),
        (
            support.join("speech"),
            "speech",
            "Python 语音环境",
            "无法确认是否有本地任务或配置依赖，只展示。",
        ),
        (
            support,
            "support",
            "内部工程与设置",
            "可能保存项目、媒体副本或偏好，不清理。",
        ),
        (
            library.join("WebKit").join(id),
            "website",
            "界面持久数据",
            "可能含工程、媒体、编辑记录或最近项目，不清理。",
        ),
        (
            cache,
            "other-cache",
            "其他缓存",
            "没有核实能否安全重建，只展示。",
        ),
        (
            library.join("Logs").join(id),
            "logs",
            "日志",
            "只展示当前应用的日志。",
        ),
        (
            library.join("HTTPStorages").join(id),
            "network",
            "网络存储",
            "包含持久连接数据，只展示。",
        ),
        (
            library.join("Preferences").join(format!("{id}.plist")),
            "prefs",
            "应用偏好",
            "保留设置。",
        ),
        (
            library
                .join("Saved Application State")
                .join(format!("{id}.savedState")),
            "state",
            "窗口状态",
            "保留用于恢复窗口的记录。",
        ),
    ] {
        if let Some(row) = fixed(vec![path], key, name, note)? {
            rows.push(row);
        }
    }
    let bytes = rows.iter().map(|r| r.bytes).sum();
    let external = projects::rows(known, home, Some(id))?;
    let project_bytes = external.iter().map(|r| r.bytes).sum();
    rows.extend(external);
    for (key, name, note) in [
        ("app", "应用与内置工具", "不计入应用数据。"),
        (
            "original",
            "工程、原始录音和导出",
            "不在磁盘上查找，也不会删除。",
        ),
        (
            "shared",
            "Codex 技能与共享 CLI",
            "由连接设置管理，不计入本版，不会清理。",
        ),
    ] {
        rows.push(Row::info(key, name, note, vec![], 0));
    }
    Ok((rows, bytes, project_bytes))
}
