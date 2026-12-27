use super::*;
use axum::response::{IntoResponse, Response};

pub(super) enum Failure {
    Status(StatusCode),
    Business(Error),
}

impl From<StatusCode> for Failure {
    fn from(status: StatusCode) -> Self {
        Self::Status(status)
    }
}
impl From<Error> for Failure {
    fn from(error: Error) -> Self {
        Self::Business(error)
    }
}

// Keep Store codes and revision hints. Local error messages can include private paths.
fn public_error(mut error: Error) -> (StatusCode, Json<Error>) {
    use axum::http::StatusCode as S;
    let (status, message) = match error.code {
        "ALIGNMENT_REQUIRED" => (
            S::UNPROCESSABLE_ENTITY,
            "选区的剪口无法可靠定位，原音已保留。",
        ),
        "DELETE_RESTORE_ALIGNMENT_REQUIRED" => (
            S::UNPROCESSABLE_ENTITY,
            "缺少准确音频边界，请改选完整字幕句或在原音波形上恢复。",
        ),
        "PROJECT_BUSY" => (
            S::SERVICE_UNAVAILABLE,
            "工程正在保存另一项更改，请稍后重试。",
        ),
        "PROJECT_IO" => (S::INTERNAL_SERVER_ERROR, "无法读写工程，请检查桌面存储。"),
        "EDIT_BUSY" => (S::LOCKED, "该项目正在另一设备编辑，请先接管。"),
        "VERSION_CONFLICT" | "PROJECT_CHANGED" => {
            (S::CONFLICT, "工程已更新，请核对最新内容后重试。")
        }
        "STALE_TEXT_RANGE" => (S::CONFLICT, "选中的文字或音频已改变，请重新选择。"),
        "OPERATION_ID_CONFLICT" => (S::CONFLICT, "操作编号已用于另一项编辑。"),
        "MEDIA_IO" => (S::INTERNAL_SERVER_ERROR, "媒体读写失败，请在桌面检查素材。"),
        _ => (S::CONFLICT, "操作未完成，请检查工程和选区。"),
    };
    error.message = message.into();
    (status, Json(error))
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        match self {
            Self::Status(code) => code.into_response(),
            Self::Business(error) => public_error(error).into_response(),
        }
    }
}

#[test]
fn retains_recovery_code_and_revision_without_local_details() {
    let mut e = Error::new("DELETE_RESTORE_ALIGNMENT_REQUIRED", "/private/project");
    e.current_revision = Some(42);
    let (status, Json(result)) = public_error(e);
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(result.code, "DELETE_RESTORE_ALIGNMENT_REQUIRED");
    assert_eq!(result.current_revision, Some(42));
    assert!(!result.message.contains("/private"));
}
