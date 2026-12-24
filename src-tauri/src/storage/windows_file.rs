//! Pin and delete the verified cache file itself, never reopen its path to delete it.
use super::{Result, selection::stale, unsafe_path};
use std::{
    fs::File,
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    path::Path,
};
use windows::Win32::{Foundation::HANDLE, Storage::FileSystem::*};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Identity {
    pub volume: u32,
    pub index: u64,
    pub links: u32,
    size: u64,
    written: (u32, u32),
}

fn pin(path: &Path, deleting: bool) -> Result<(File, Identity)> {
    let mut options = File::options();
    options
        .access_mode(FILE_READ_ATTRIBUTES.0 | if deleting { DELETE.0 } else { 0 })
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0 | FILE_FLAG_BACKUP_SEMANTICS.0);
    if deleting {
        options.share_mode(0);
    }
    let file = options.open(path).map_err(|_| stale())?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file owns the handle and info is writable for the call.
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
        .map_err(|_| stale())?;
    if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
        || (deleting
            && (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0
                || info.nNumberOfLinks != 1))
    {
        return Err(unsafe_path());
    }
    let id = Identity {
        volume: info.dwVolumeSerialNumber,
        index: (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
        links: info.nNumberOfLinks,
        size: (u64::from(info.nFileSizeHigh) << 32) | u64::from(info.nFileSizeLow),
        written: (
            info.ftLastWriteTime.dwHighDateTime,
            info.ftLastWriteTime.dwLowDateTime,
        ),
    };
    if id.index == 0 {
        return Err(unsafe_path());
    }
    Ok((file, id))
}

pub(super) fn identity(path: &Path) -> Result<Identity> {
    pin(path, false).map(|(_, id)| id)
}

pub(super) fn unlink(path: &Path, expected: &Identity) -> Result<()> {
    let (file, id) = pin(path, true)?;
    if &id != expected {
        return Err(stale());
    }
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    // SAFETY: the structure matches FileDispositionInfo and both borrows live through the call.
    unsafe {
        SetFileInformationByHandle(
            HANDLE(file.as_raw_handle()),
            FileDispositionInfo,
            std::ptr::from_ref(&disposition).cast(),
            std::mem::size_of_val(&disposition) as u32,
        )
    }
    .map_err(|_| stale())
}
