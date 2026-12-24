//! One Shell operation per confirmed target. Never retry as a filesystem delete.
use super::{Error, Result, Stamp};
use std::{
    path::{Component, Path, Prefix},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};
use windows::{
    Win32::{
        Foundation::E_ABORT,
        Storage::FileSystem::GetDriveTypeW,
        System::{Com::*, WindowsProgramming::DRIVE_FIXED},
        UI::Shell::*,
    },
    core::{HRESULT, HSTRING, PCWSTR, Ref, Result as ComResult, implement},
};

fn unavailable() -> Error {
    Error::new(
        "PROJECT_TRASH",
        "未能确认项目已移入回收站。请检查文件占用、磁盘和回收站设置后刷新。",
    )
}

pub(super) fn trash(stamp: &Stamp) -> Result<()> {
    stamp.verify()?;
    let target = stamp.clone();
    // Desktop tasks may already run in a multithreaded COM apartment.
    std::thread::Builder::new()
        .spawn(move || recycle(target))
        .map_err(|_| unavailable())?
        .join()
        .map_err(|_| unavailable())?
        .map_err(|_| unavailable())
}

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: created only after successful initialization on this thread.
        unsafe { CoUninitialize() }
    }
}

pub(super) fn preflight(path: &Path) -> Result<()> {
    local_disk(path).map(|_| ()).map_err(|_| {
        Error::new(
            "PROJECT_TRASH_VOLUME",
            "仅支持将本地固定磁盘上的项目移到回收站。请在项目菜单选择「在文件管理器显示」后手动处理。",
        )
    })
}

fn local_disk(path: &Path) -> ComResult<HSTRING> {
    let path = dunce::simplified(path);
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return Err(E_ABORT.into());
    };
    let Prefix::Disk(letter) = prefix.kind() else {
        return Err(E_ABORT.into());
    };
    let root = HSTRING::from(format!("{}:\\", char::from(letter)));
    // SAFETY: root is a live, null-terminated drive root.
    if !path.is_absolute() || unsafe { GetDriveTypeW(&root) } != DRIVE_FIXED {
        return Err(E_ABORT.into());
    }
    Ok(HSTRING::from(path))
}

fn recycle(target: Stamp) -> ComResult<()> {
    let path = local_disk(&target.path)?;
    let completed = Arc::new(AtomicBool::new(false));
    // SAFETY: all Shell objects are confined to this initialized apartment,
    // released before Apartment drops. The path lives through item creation.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let _apartment = Apartment;
        let item: IShellItem = SHCreateItemFromParsingName(&path, None)?;
        let operation: IFileOperation =
            CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER)?;
        operation.SetOperationFlags(
            FOFX_RECYCLEONDELETE
                | FOF_ALLOWUNDO
                | FOF_NO_UI
                | FOFX_EARLYFAILURE
                | FOF_NO_CONNECTED_ELEMENTS
                | FOF_NORECURSEREPARSE
                | FOF_WANTNUKEWARNING,
        )?;
        let sink: IFileOperationProgressSink = RecycleOnly {
            target,
            completed: completed.clone(),
        }
        .into();
        operation.DeleteItem(&item, &sink)?;
        operation.PerformOperations()?;
        if operation.GetAnyOperationsAborted()?.as_bool() || !completed.load(Ordering::Acquire) {
            return Err(E_ABORT.into());
        }
    }
    Ok(())
}

#[implement(IFileOperationProgressSink)]
struct RecycleOnly {
    target: Stamp,
    completed: Arc<AtomicBool>,
}

fn require_recycle(flags: u32) -> ComResult<()> {
    if flags & TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32 == 0 {
        return Err(E_ABORT.into());
    }
    Ok(())
}

impl IFileOperationProgressSink_Impl for RecycleOnly_Impl {
    fn PreDeleteItem(&self, flags: u32, item: Ref<IShellItem>) -> ComResult<()> {
        require_recycle(flags)?;
        let path = local_disk(&self.target.path)?;
        // SAFETY: both items are live during this synchronous Shell callback.
        unsafe {
            let expected: IShellItem = SHCreateItemFromParsingName(&path, None)?;
            if item.ok()?.Compare(&expected, SICHINT_CANONICAL.0 as u32)? != 0 {
                return Err(E_ABORT.into());
            }
        }
        self.target.verify().map_err(|_| E_ABORT.into())
    }
    fn PostDeleteItem(
        &self,
        flags: u32,
        _: Ref<IShellItem>,
        status: HRESULT,
        recycled: Ref<IShellItem>,
    ) -> ComResult<()> {
        require_recycle(flags)?;
        status.ok()?;
        recycled.ok()?;
        self.completed.store(true, Ordering::Release);
        Ok(())
    }
    fn StartOperations(&self) -> ComResult<()> {
        Ok(())
    }
    fn FinishOperations(&self, _: HRESULT) -> ComResult<()> {
        Ok(())
    }
    fn PreRenameItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> ComResult<()> {
        Err(E_ABORT.into())
    }
    fn PostRenameItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: &PCWSTR,
        _: HRESULT,
        _: Ref<IShellItem>,
    ) -> ComResult<()> {
        Ok(())
    }
    fn PreMoveItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: Ref<IShellItem>,
        _: &PCWSTR,
    ) -> ComResult<()> {
        Err(E_ABORT.into())
    }
    fn PostMoveItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: Ref<IShellItem>,
        _: &PCWSTR,
        _: HRESULT,
        _: Ref<IShellItem>,
    ) -> ComResult<()> {
        Ok(())
    }
    fn PreCopyItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: Ref<IShellItem>,
        _: &PCWSTR,
    ) -> ComResult<()> {
        Err(E_ABORT.into())
    }
    fn PostCopyItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: Ref<IShellItem>,
        _: &PCWSTR,
        _: HRESULT,
        _: Ref<IShellItem>,
    ) -> ComResult<()> {
        Ok(())
    }
    fn PreNewItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> ComResult<()> {
        Err(E_ABORT.into())
    }
    fn PostNewItem(
        &self,
        _: u32,
        _: Ref<IShellItem>,
        _: &PCWSTR,
        _: &PCWSTR,
        _: u32,
        _: HRESULT,
        _: Ref<IShellItem>,
    ) -> ComResult<()> {
        Ok(())
    }
    fn UpdateProgress(&self, _: u32, _: u32) -> ComResult<()> {
        Ok(())
    }
    fn ResetTimer(&self) -> ComResult<()> {
        Ok(())
    }
    fn PauseTimer(&self) -> ComResult<()> {
        Ok(())
    }
    fn ResumeTimer(&self) -> ComResult<()> {
        Ok(())
    }
}

#[test]
fn permanent_delete_and_network_paths_are_rejected() {
    assert!(require_recycle(0).is_err());
    assert!(require_recycle(TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32).is_ok());
    assert!(local_disk(Path::new(r"\\server\share\访谈.podedit")).is_err());
    assert_eq!(
        preflight(Path::new(r"\\server\share\访谈.podedit"))
            .unwrap_err()
            .code,
        "PROJECT_TRASH_VOLUME"
    );
}

#[test]
fn shell_callback_checks_the_confirmed_item_without_deleting_it() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("访谈 A.podedit");
    std::fs::write(&path, b"sample").unwrap();
    let target = Stamp::ordinary(&path).unwrap();
    let name = local_disk(&path).unwrap();
    // SAFETY: this test owns its COM apartment and never schedules a delete.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap();
        let _apartment = Apartment;
        let item: IShellItem = SHCreateItemFromParsingName(&name, None).unwrap();
        let sink: IFileOperationProgressSink = RecycleOnly {
            target,
            completed: Arc::new(AtomicBool::new(false)),
        }
        .into();
        let flags = TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32;
        assert!(sink.PreDeleteItem(0, &item).is_err());
        sink.PreDeleteItem(flags, &item).unwrap();
        std::fs::write(&path, b"changed file").unwrap();
        assert!(sink.PreDeleteItem(flags, &item).is_err());
        assert!(path.is_file());
    }
}
