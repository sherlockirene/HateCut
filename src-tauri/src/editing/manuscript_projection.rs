use crate::{
    live::{Mark, Result},
    media::{Asset, StructureKind, TrackDocument},
    timeline::{self, Sequence},
    wave,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    sync::Arc,
};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Word {
    pub(crate) id: String,
    pub(crate) clip_id: String,
    #[serde(default)]
    occurrence: String,
    pub(crate) source_id: String,
    pub(crate) word_id: String,
    pub(crate) text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) emotion: Option<crate::speech::SourceEmotion>,
    pub(crate) start_frame: u64,
    pub(crate) end_frame: u64,
    pub(crate) partial: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(crate) character_timed: bool,
    pub(crate) source_start_frame: u64,
    pub(crate) source_end_frame: u64,
    pub(crate) paragraph_start: bool,
    #[serde(default)]
    pub(crate) paragraph_join: bool,
    pub(crate) heading: Option<Heading>,
    cut_before: Option<Cut>,
}

#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct Heading {
    pub(crate) title: String,
    pub(crate) level: u8,
    // Source headings omit the field. Sequence headings can carry an explicit null.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) summary: Option<Option<String>>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Cut {
    frame: u64,
    skipped_frames: Option<u64>,
}

pub(crate) struct Projection {
    pub(crate) words: Vec<Word>,
    pub(crate) marks: Vec<Mark>,
}

// Keyed by sequence occurrence, source and explicit stream.
pub(crate) type SourceWindows = BTreeMap<(String, String, Option<usize>), Vec<wave::Range>>;

pub(crate) fn project(
    sequence: &Sequence,
    assets: &[Asset],
    primary_streams: &BTreeMap<String, usize>,
    windows: Option<&SourceWindows>,
    mut read_track: impl FnMut(&str, usize) -> Result<Arc<TrackDocument>>,
) -> Result<Projection> {
    let mut documents = BTreeMap::new();
    let mut words = Vec::new();
    let mut marks = BTreeMap::<String, Mark>::new();
    let mut previous: Option<&timeline::Clip> = None;
    let mut pending_cut = None;
    let logical_cuts = sequence.manuscript_cut_ranges();
    for (clip, placed) in sequence.placed() {
        if let Some(left) = previous {
            let same = left.source_id == clip.source_id && left.stream == clip.stream;
            if !same || left.source_end_frame != clip.source_start_frame {
                let gap = same
                    .then(|| {
                        clip.source_start_frame
                            .saturating_sub(left.source_end_frame)
                    })
                    .filter(|gap| *gap > 0);
                pending_cut = Some(Cut {
                    frame: placed.start,
                    skipped_frames: gap,
                });
            }
        }
        previous = Some(clip);
        let actual = wave::Range {
            start: clip.source_start_frame,
            end: clip.source_end_frame,
        };
        let logical = logical_cuts
            .get(clip.id.as_str())
            .copied()
            .unwrap_or(actual);
        if logical.start >= logical.end {
            continue;
        }
        let full = [logical];
        let scopes = match windows {
            Some(windows) => match windows.get(&(
                sequence.root(clip).into(),
                clip.source_id.clone(),
                clip.stream,
            )) {
                Some(ranges) => ranges.as_slice(),
                None => continue,
            },
            None => &full,
        };
        let asset = timeline::find_asset(assets, &clip.source_id)?;
        let stream = clip.stream.unwrap_or_else(|| {
            primary_streams
                .get(&asset.id)
                .copied()
                .unwrap_or(asset.media.primary_stream_index)
        });
        if !asset.aligned_streams.contains(&stream) {
            continue;
        }
        let (doc, headings, paragraphs, mark_indexes) =
            match documents.entry((asset.id.as_str(), stream)) {
                std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
                std::collections::btree_map::Entry::Vacant(entry) => {
                    let doc = read_track(&asset.id, stream)?;
                    let mut headings: BTreeMap<_, _> = doc
                        .outline
                        .iter()
                        .map(|heading| (heading.first_word_id.clone(), (1, heading.label.clone())))
                        .collect();
                    let mut paragraphs = HashSet::new();
                    for structure in &doc.structure {
                        match &structure.kind {
                            StructureKind::Heading { level, title } => {
                                headings.insert(structure.word_id.clone(), (*level, title.clone()));
                            }
                            StructureKind::Paragraph => {
                                paragraphs.insert(structure.word_id.clone());
                            }
                            StructureKind::Remove | StructureKind::Join => {}
                        }
                    }
                    let mut mark_indexes = BTreeMap::<String, Vec<usize>>::new();
                    for (index, mark) in doc.marks.iter().enumerate() {
                        for id in &mark.anchor.ids {
                            mark_indexes.entry(id.clone()).or_default().push(index);
                        }
                    }
                    entry.insert((doc, headings, paragraphs, mark_indexes))
                }
            };
        let origin = asset.media.start_us.unwrap_or(0);
        let frame = |us: i64| wave::to_frame(us.saturating_sub(origin).max(0) as u64);
        let mut next = 0;
        for scope in scopes {
            let lower = logical.start.max(scope.start);
            let upper = logical.end.min(scope.end);
            if lower > upper {
                continue;
            }
            let first = next.max(doc.words.partition_point(|word| frame(word.end_us) < lower));
            for (index, word) in doc.words.iter().enumerate().skip(first) {
                let start = frame(word.start_us);
                if start > upper {
                    break;
                }
                next = index + 1;
                let logical_start = start.max(logical.start);
                let end = frame(word.end_us);
                let logical_end = end.min(logical.end);
                if logical_start >= logical_end {
                    continue;
                }
                // Legacy audio-only slips can leave a whole word outside the
                // retained clip. Do not consume the pending join on a ghost word.
                let Some(wave::Range {
                    start: source_start,
                    end: source_end,
                }) = actual.intersect(wave::Range {
                    start: logical_start,
                    end: logical_end,
                })
                else {
                    continue;
                };
                let partial = start != source_start || end != source_end;
                let logical_partial = start != logical_start || end != logical_end;
                let occurrence = if logical_partial {
                    clip.id.as_str()
                } else {
                    sequence.root(clip)
                };
                let id = timeline::word_occurrence_id(occurrence, &word.id);
                for &index in mark_indexes.get(&word.id).into_iter().flatten() {
                    let source_mark = &doc.marks[index];
                    let key = format!("{}:{stream}:{}", asset.id, source_mark.id);
                    let mark = marks.entry(key.clone()).or_insert_with(|| {
                        let mut mark = source_mark.clone();
                        mark.id = key;
                        mark.anchor.ids.clear();
                        mark
                    });
                    mark.anchor.ids.push(id.clone());
                }
                let local = (!sequence.structure.is_empty())
                    .then(|| sequence.structure_key(clip, &word.id))
                    .and_then(|key| sequence.structure.get(&key))
                    .filter(|entry| (logical_start..logical_end).contains(&entry.source_frame));
                let heading = match local {
                    Some(entry) => match &entry.kind {
                        StructureKind::Heading { level, title } => Some(Heading {
                            level: *level,
                            title: title.clone(),
                            summary: Some(entry.summary.clone()),
                        }),
                        _ => None,
                    },
                    None => headings.get(&word.id).map(|(level, title)| Heading {
                        level: *level,
                        title: title.clone(),
                        summary: None,
                    }),
                };
                let paragraph = local.map_or_else(
                    || paragraphs.contains(&word.id),
                    |entry| entry.kind == StructureKind::Paragraph,
                );
                words.push(Word {
                    id,
                    clip_id: clip.id.clone(),
                    occurrence: sequence.root(clip).to_owned(),
                    source_id: asset.id.clone(),
                    word_id: word.id.clone(),
                    text: word.text.clone(),
                    emotion: crate::speech::source_emotion_at(
                        &doc.emotions,
                        origin.saturating_add(
                            ((u128::from(source_start + (source_end - source_start) / 2)
                                * 1_000_000)
                                / u128::from(wave::RATE)) as i64,
                        ),
                    )
                    .cloned(),
                    heading,
                    paragraph_start: paragraph,
                    paragraph_join: local.is_some_and(|entry| entry.kind == StructureKind::Join),
                    cut_before: pending_cut.take(),
                    start_frame: placed.start + source_start - clip.source_start_frame,
                    end_frame: placed.start + source_end - clip.source_start_frame,
                    source_start_frame: source_start,
                    source_end_frame: source_end,
                    partial,
                    character_timed: word.character_timed,
                });
            }
        }
    }
    Ok(Projection {
        words,
        marks: marks.into_values().collect(),
    })
}
