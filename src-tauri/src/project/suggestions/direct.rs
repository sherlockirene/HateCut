//! Single versioned projection, batched detection, one reversible timeline edit.
use super::super::speech_jobs::quiet;
use super::{Request, Store, check_manuscript_version, invalid, snapshots};
use crate::{
    live::{Error, Result},
    timeline::EditCommand,
    wave::Range,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{cell::Cell, collections::BTreeMap, time::Instant};

fn touches_mute(mutes: &[crate::wave::Mute], start: u64, end: u64) -> bool {
    mutes
        .iter()
        .any(|m| m.source.start < end && start < m.source.end)
}

#[derive(Default)]
pub(super) struct Stats {
    candidates: usize,
    skipped_track: usize,
    skipped_timing: usize,
    skipped_restore: usize,
    skipped_muted: usize,
    skipped_protected: usize,
}
pub(super) struct Candidate {
    pub index: usize,
    pub len: usize,
    pub range: Range,
    pub kind: &'static str,
    pub reason: &'static str,
    pub tail: Option<(u64, String)>,
}
pub(super) struct Scan<'a> {
    pub doc: &'a super::Manuscript,
    pub assets: &'a [crate::media::Asset],
    pub sequence: &'a crate::timeline::Sequence,
    pub cache: &'a std::path::Path,
    pub detector: &'a mut quiet::Detector,
    pub enhanced: bool,
    pub req: &'a Request,
}
impl Scan<'_> {
    pub(super) fn review(
        self,
        scores: Vec<f32>,
        accept: impl FnMut(Candidate) -> Result<bool>,
    ) -> Result<()> {
        self.run(scores, None, accept).map(|_| ())
    }
    fn run(
        self,
        scores: Vec<f32>,
        job: Option<&Job>,
        mut accept: impl FnMut(Candidate) -> Result<bool>,
    ) -> Result<Stats> {
        let Self {
            doc,
            assets,
            sequence,
            cache,
            detector,
            enhanced,
            req,
        } = self;
        let direct = job.is_some();
        let (min, keep) = req.timing()?;
        let mut stats = Stats::default();
        let clips: BTreeMap<_, _> = sequence.clips.iter().map(|c| (c.id.as_str(), c)).collect();
        let protected = doc.protected_ids();
        let mut last_end = 0;
        let count = Cell::new(0);
        doc.scan_cleanup(
            min,
            req.cleanup,
            scores,
            |i, n| job.map_or(Ok(()), |j| j.progress("scan", i, n, count.get())),
            |words, i, kind, reason| {
                if !match kind {
                    "pause" => req.pauses != Some(false),
                    "filler" => req.fillers.unwrap_or(!direct),
                    "repeated_start" => req.repeats.unwrap_or(!direct),
                    _ => false,
                } {
                    return Ok(false);
                }
                stats.candidates += 1;
                let first = &words[0];
                let last = words.last().unwrap();
                if words.iter().any(|w| protected.contains(w.id.as_str())) {
                    stats.skipped_protected += 1;
                    return Ok(false);
                }
                if words.iter().any(|w| {
                    w.partial
                        || w.clip_id != first.clip_id
                        || w.source_id != first.source_id
                        || w.start_frame >= w.end_frame
                }) {
                    return Ok(false);
                }
                let Some(asset) = assets
                    .iter()
                    .find(|a| a.id == first.source_id && a.supports_fine())
                else {
                    stats.skipped_track += 1;
                    return Ok(false);
                };
                let Some(clip) = clips.get(first.clip_id.as_str()) else {
                    return Ok(false);
                };
                if clip
                    .stream
                    .is_some_and(|s| s != asset.media.primary_stream_index)
                {
                    stats.skipped_track += 1;
                    return Ok(false);
                }
                // Single-track SRT gaps already have independent VAD verification.
                if (asset.media.tracks.len() > 1 || (direct && kind != "pause"))
                    && words.iter().any(|w| !w.character_timed)
                {
                    stats.skipped_timing += 1;
                    return Ok(false);
                }
                let mut tail_info = None;
                let range = if kind == "pause" {
                    let Some(k) = detector.pause(cache, asset, first, last, keep * 48)? else {
                        return Ok(false);
                    };
                    Range {
                        start: first.end_frame + k / 2,
                        end: last.start_frame - (k - k / 2),
                    }
                } else {
                    let mut end = last.end_frame;
                    if kind == "filler"
                        && words.len() == 1
                        && enhanced
                        && let Some(next) = doc.delayed_neighbor(i)
                        && let Some(tail) = quiet::filler_tail(cache, asset, first, next)
                        && tail < next.start_frame - end
                    {
                        end += tail;
                        tail_info = Some((tail, next.id.clone()));
                    }
                    Range {
                        start: first.start_frame,
                        end,
                    }
                };
                let root = sequence.root(clip);
                let source_start = first.source_start_frame + (range.start - first.start_frame);
                let source_end = source_start + range.end.saturating_sub(range.start);
                if touches_mute(sequence.mutes_for(clip), source_start, source_end) {
                    stats.skipped_muted += 1;
                    return Ok(false);
                }
                if sequence.restored_fine.iter().any(|r| {
                    r.id == root
                        && r.source_id == clip.source_id
                        && r.stream == clip.stream
                        && r.source_start_frame < source_end
                        && r.source_end_frame > source_start
                }) {
                    stats.skipped_restore += 1;
                    return Ok(false);
                }
                if range.start >= range.end || last_end > range.start {
                    return Ok(false);
                }

                let end = range.end;
                if !accept(Candidate {
                    index: i,
                    len: words.len(),
                    range,
                    kind,
                    reason,
                    tail: tail_info,
                })? {
                    return Ok(false);
                }
                last_end = end;
                count.set(count.get() + 1);
                Ok(true)
            },
        )?;
        Ok(stats)
    }
}

fn stopped() -> Error {
    Error::new("FINE_STOPPED", "已停止精剪，音频未改变。")
}

// Compare the ticket at every checkpoint and in the actual write transaction.
// A disconnected browser can query the same job as the desktop and CLI.
struct Job {
    db: Connection,
    ticket: String,
    last: Cell<Option<Instant>>,
    import: bool,
}
impl Job {
    fn start(db: Connection, import: bool) -> Result<Self> {
        db.execute_batch("CREATE TABLE IF NOT EXISTS fine_task(slot INTEGER PRIMARY KEY, ticket TEXT NOT NULL, active INTEGER NOT NULL, touched INTEGER NOT NULL, data TEXT NOT NULL)")?;
        let ticket: String = db.query_row("SELECT lower(hex(randomblob(16)))", [], |r| r.get(0))?;
        let claimed = db.execute(
            "INSERT INTO fine_task VALUES(1,?1,1,unixepoch(),?2)
             ON CONFLICT(slot) DO UPDATE SET ticket=?1,active=1,touched=unixepoch(),data=?2
             WHERE active=0 OR touched<unixepoch()-600
             OR (?3 AND json_extract(data,'$.import')=1)",
            params![
                ticket,
                json!({"phase":"prepare","import":import}).to_string(),
                import
            ],
        )?;
        if claimed != 1 {
            return Err(Error::new("FINE_BUSY", "此工程已有精剪任务。"));
        }
        Ok(Self {
            db,
            ticket,
            last: Cell::new(None),
            import,
        })
    }
    fn set(&self, db: &Connection, data: Value, active: bool) -> Result<()> {
        let changed = db.execute(
            "UPDATE fine_task SET data=?1,active=?2,touched=unixepoch()
             WHERE slot=1 AND ticket=?3 AND active=1",
            params![data.to_string(), active, self.ticket],
        )?;
        if changed != 1 {
            return Err(stopped());
        }
        Ok(())
    }
    fn progress(&self, phase: &str, processed: usize, total: usize, count: usize) -> Result<()> {
        if processed > 0
            && processed < total
            && self
                .last
                .get()
                .is_some_and(|t| t.elapsed().as_millis() < 200)
        {
            return Ok(());
        }
        self.last.set(Some(Instant::now()));
        self.set(
            &self.db,
            json!({"phase":phase,"import":self.import,"processed":processed,"total":total,"count":count}),
            true,
        )
    }
}
impl Drop for Job {
    fn drop(&mut self) {
        let _ = self.set(&self.db, json!({"phase":"failed"}), false);
    }
}

impl Store {
    pub(in crate::project) fn fine_status(&self, input: &Value) -> Result<Value> {
        if input["op"] == "fine_status" && input["check"] == true {
            let detector = quiet::Detector::new();
            let jobs = self.speech_status()?;
            let ready = detector.ready();
            let enhancement = ready && crate::components::cleanup::acquire().is_ok();
            let mut status = self.fine_status(&json!({"op":"fine_status"}))?;
            status["readiness"] = json!({"vadReady":ready,"enhancement":enhancement,"jobs":jobs});
            return Ok(status);
        }
        let db = self.connect(false)?;
        Self::fine_status_from(&db, input)
    }
    pub(in crate::project) fn fine_status_from(db: &Connection, input: &Value) -> Result<Value> {
        if !snapshots::exists(db, "fine_task")? {
            return Ok(json!({"phase":"idle"}));
        }
        if input["op"] == "fine_stop" {
            let ticket = input["ticket"].as_str().ok_or_else(invalid)?;
            if db.execute(
                "UPDATE fine_task SET active=0,data=?1 WHERE slot=1 AND ticket=?2 AND active=1",
                params![json!({"phase":"stopped"}).to_string(), ticket],
            )? != 1
            {
                return Err(stopped());
            }
        }
        let row: Option<(String, String, bool)> = db.query_row(
            "SELECT ticket,data,active=1 AND touched<unixepoch()-600 FROM fine_task WHERE slot=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        ).optional()?;
        let Some((ticket, data, expired)) = row else {
            return Ok(json!({"phase":"idle"}));
        };
        let mut result: Value = if expired {
            json!({"phase":"interrupted"})
        } else {
            serde_json::from_str(&data)?
        };
        result["ticket"] = ticket.into();
        Ok(result)
    }

    pub(crate) fn prepare_fine(&self, input: Value) -> Result<impl FnOnce() -> Result<Value> + '_> {
        self.prepare_fine_internal(input, false)
    }
    pub(in crate::project) fn prepare_import_fine(
        &self,
        input: Value,
    ) -> Result<impl FnOnce() -> Result<Value> + '_> {
        self.prepare_fine_internal(input, true)
    }
    fn prepare_fine_internal(
        &self,
        input: Value,
        import: bool,
    ) -> Result<impl FnOnce() -> Result<Value> + '_> {
        let req: Request = serde_json::from_value(input).map_err(|_| invalid())?;
        if req.op != "fine" {
            return Err(invalid());
        }
        req.timing()?;
        let revision = req.revision.ok_or_else(invalid)?;
        let change = req.change.ok_or_else(invalid)?;
        let mut db = self.connect(false)?;
        let tx = db.transaction()?;
        let snapshot = Self::read(&tx)?.current.with_routes();
        check_manuscript_version(&snapshot, revision, change)?;
        // Only the holder of speech.lock may reclaim a crashed import task.
        let job = Job::start(self.connect(false)?, import)?;
        let doc = Self::manuscript_from(&tx, &snapshot)?;
        tx.commit()?;
        let mut sequence = snapshot
            .draft
            .project_sequence(&snapshot.assets)?
            .into_owned();
        let cache = crate::pcm_cache::directory(&self.0);
        let _idle = crate::pcm_cache::ReclaimOnIdle(&cache);
        job.progress("models", 0, 0, 0)?;
        let mut detector = quiet::Detector::new();
        let ready = detector.ready();
        let report = doc.cleanup_scores_progress(
            req.cleanup,
            detector.profiles(),
            req.enhance == Some(true) && req.fillers == Some(true),
            &job.db,
            |i, n| job.progress("model", i, n, 0),
        )?;
        let (enhancement, scores) = (report.state, report.keep);
        let mut cuts = Vec::new();
        let count = Cell::new(0);
        let mut calibrated = 0;
        let mut removed = 0;
        let mut reasons = BTreeMap::new();
        let mut breakdown = BTreeMap::<String, usize>::new();
        let mut samples = BTreeMap::<String, u64>::new();
        let stats = if ready {
            Scan {
                doc: &doc,
                assets: &snapshot.assets,
                sequence: &sequence,
                cache: &cache,
                detector: &mut detector,
                enhanced: enhancement == "active",
                req: &req,
            }
            .run(scores, Some(&job), |candidate| {
                let Candidate {
                    range,
                    kind,
                    reason,
                    tail,
                    ..
                } = candidate;
                calibrated += usize::from(tail.is_some());
                *breakdown.entry(kind.to_string()).or_default() += 1;
                samples
                    .entry(kind.to_string())
                    .or_insert(range.start - removed);
                reasons.entry(range.start - removed).or_insert(reason);
                removed += range.end - range.start;
                cuts.push(range);
                count.set(cuts.len());
                Ok(true)
            })?
        } else {
            Stats::default()
        };
        let Stats {
            candidates,
            skipped_track,
            skipped_timing,
            skipped_restore,
            skipped_muted,
            skipped_protected,
        } = stats;
        let before = sequence.frame_count();
        let first_trace = sequence.trace_count();
        job.progress("traces", 0, 0, cuts.len())?;
        if !cuts.is_empty() {
            let mut documents = BTreeMap::new();
            let mut index = 0;
            sequence.edit(
                EditCommand::DeleteRanges { ranges: cuts },
                revision,
                |seq, range| {
                    index += 1;
                    if index % 64 == 0 {
                        job.progress("traces", index, count.get(), count.get())?;
                    }
                    Self::describe_timeline_range(&db, &snapshot, &mut documents, seq, range)
                },
            )?;
            if sequence.frame_count() == 0 {
                return Err(invalid());
            }
            sequence.explain_cleanup(first_trace, &reasons);
        }
        let saved = before - sequence.frame_count();
        job.progress("saving", 0, 0, count.get())?;
        let mut result = json!({
            "phase": "done", "ticket": job.ticket,
            "outcome":if !ready {"unavailable"} else if count.get()>0 {"applied"} else if candidates==0 {"empty"} else {"skipped"},
            "breakdown":breakdown,"sampleFrames":samples,"skippedMuted":skipped_muted,"skippedProtected":skipped_protected, "revision": revision, "change": change,
            "appliedCount": count.get(), "savedMs": saved / 48, "enhancement": enhancement,
            "modelCacheHits":report.hits,"modelInferences":report.misses,
            "alignmentChecks":detector.checks,"count":0,"batch":job.ticket,
            "candidateCount":candidates,"skippedTrack":skipped_track,"skippedTiming":skipped_timing,
            "skippedRestored":skipped_restore,"untimedCount":doc.untimed_count(),
            "calibratedFillers": calibrated, "vadReady": ready, "muted": false
        });
        Ok(move || {
            let written = self.write_edit("desktop", true, None, |state, tx| {
                check_manuscript_version(&state.current, revision, change)?;
                if saved > 0 {
                    snapshots::before_fine(tx, &self.0)?;
                    let mut draft = state.current.draft.clone();
                    draft.main_sequence = Some(sequence);
                    state.apply(draft);
                    result["revision"] = state.current.revision.into();
                    result["change"] = (state.current.change + 1).into();
                }
                if import
                    && tx.execute(
                        "UPDATE import_plan SET phase=?1 WHERE expected=?2 AND phase='speech'",
                        params![if ready { "done" } else { "missing" }, change as i64],
                    )? != 1
                {
                    return Err(stopped());
                }
                job.set(tx, result.clone(), false)?;
                Ok(saved > 0)
            })?;
            result["revision"] = written.revision.into();
            result["change"] = written.change.into();
            Ok(result)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mute_guard_uses_source_frames_and_half_open_intervals() {
        use crate::{
            timeline::{Clip, Sequence},
            wave::Mute,
        };
        let mut seq = Sequence::default();
        seq.mutes.push(Mute {
            source: Range {
                start: 100,
                end: 200,
            },
            stream: 1,
            keep_streams: vec![],
        });
        let clip = Clip {
            id: "a".into(),
            source_id: "s".into(),
            source_start_frame: 0,
            source_end_frame: 500,
            stream: None,
        };
        assert!(!touches_mute(seq.mutes_for(&clip), 50, 100));
        assert!(touches_mute(seq.mutes_for(&clip), 99, 101));
        assert!(touches_mute(seq.mutes_for(&clip), 110, 160));
        assert!(!touches_mute(seq.mutes_for(&clip), 200, 300));
    }
    #[test]
    fn restarted_import_reclaims_only_automatic_work() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("task.sqlite");
        let start = |auto| Job::start(Connection::open(&path).unwrap(), auto);
        let old = start(true).unwrap();
        old.progress("scan", 1, 2, 0).unwrap();
        assert!(start(false).is_err());
        let next = start(true).unwrap();
        assert_ne!(old.ticket, next.ticket);
        assert!(old.set(&old.db, json!({}), false).is_err());
        drop(next);
        let _manual = start(false).unwrap();
        assert!(start(true).is_err());
    }
    #[test]
    fn stop_invalidates_only_the_current_ticket() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("task.sqlite");
        let open = || Connection::open(&path).unwrap();
        let job = Job::start(open(), false).unwrap();
        assert!(matches!(
            Job::start(open(), false),
            Err(Error {
                code: "FINE_BUSY",
                ..
            })
        ));
        let store = Store(path.clone());
        let read = || store.fine_status(&json!({"op":"fine_status"})).unwrap();
        job.progress("scan", 128, 256, 3).unwrap();
        assert_eq!(read()["processed"], 128);
        let stop = json!({"op":"fine_stop","ticket":job.ticket});
        assert_eq!(store.fine_status(&stop).unwrap()["phase"], "stopped");
        let next = Job::start(open(), false).unwrap();
        assert!(store.fine_status(&stop).is_err());
        assert!(job.set(&open(), json!({"phase":"done"}), false).is_err());
        drop(job);
        assert_eq!(read()["ticket"], next.ticket);
        drop(next);
        assert_eq!(read()["phase"], "failed");
    }
}
