use super::*;
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub(super) enum Read {
    TimelineChanges {
        after: u64,
    },
    TimelineOperation {
        id: String,
    },
    TimelineCutAudio {
        revision: u64,
        target: crate::project::cut_audio::CutAudioTarget,
    },
    TimelineDeletedAudio {
        revision: u64,
        input: crate::project::deleted_audio::DeletedWindow,
    },
    Assets {
        known: i64,
    },
    Waveform {
        asset_id: String,
        stream: usize,
    },
    WaveInfo {
        asset_id: String,
    },
}

pub(super) async fn read(
    Extension(s): Extension<Shared>,
    Json(input): Json<Read>,
) -> Http<Json<Value>> {
    work(move || {
        let store = s.store()?;
        query(&store, input).map(Json).map_err(Into::into)
    })
    .await
}

fn query(store: &Store, input: Read) -> Result<Value> {
    Ok(match input {
        Read::TimelineChanges { after } => store.manuscript_changes(after)?,
        Read::TimelineOperation { id } => json!(store.manuscript_operation(&id, None)?),
        Read::TimelineCutAudio { revision, target } => {
            json!(store.cut_audio_view(revision, target)?)
        }
        Read::TimelineDeletedAudio { revision, input } => {
            json!(store.deleted_audio(revision, input)?)
        }
        Read::WaveInfo { asset_id } => json!(store.wave_info(&asset_id)?),
        Read::Waveform { asset_id, stream } => {
            let state = store.snapshot()?;
            let asset = crate::timeline::find_asset(&state.assets, &asset_id)?;
            asset.track(stream)?;
            json!(store.track_waveform(asset, stream)?)
        }
        Read::Assets { known } => {
            let snapshot = if known < 0 {
                Some(store.snapshot()?)
            } else {
                store.since(known as u64)?
            };
            match snapshot {
                None => Value::Null,
                Some(mut state) => {
                    for asset in &mut state.assets {
                        asset.path = PathBuf::from(asset.path.file_name().unwrap_or_default());
                    }
                    json!({"change":state.change,"revision":state.revision,"assets":state.assets,"intents":[]})
                }
            }
        }
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Source {
    asset_id: String,
    stream: usize,
    start_us: u64,
    end_us: u64,
    review: bool,
}

pub(super) async fn source(
    Extension(s): Extension<Shared>,
    Json(input): Json<Source>,
) -> Http<impl axum::response::IntoResponse> {
    let Source {
        asset_id,
        stream,
        start_us,
        end_us,
        review,
    } = input;
    if start_us >= end_us || end_us - start_us > 20_000_000 {
        return Err(StatusCode::BAD_REQUEST.into());
    }
    let permit = s
        .render
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| StatusCode::GONE)?;
    work(move || {
        let _permit = permit;
        let store = s.store()?;
        let bytes = if review {
            store.speech_review_audio(&asset_id, stream, start_us, end_us)?
        } else {
            crate::media::preview(&store.asset(&asset_id)?, stream, start_us, end_us)?.0
        };
        Ok(([("content-type", "audio/wav")], bytes))
    })
    .await
}
