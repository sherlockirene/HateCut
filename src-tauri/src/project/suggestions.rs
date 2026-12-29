//! Suggestions hold references to existing manuscript operations, never a second timeline.
mod direct;
use super::{manuscript::check_manuscript_version, snapshots, store::Store};
use crate::{
    live::{Error, Result, dictionary},
    manuscript::{Manuscript, Patch, PatchOperation},
};
use rusqlite::{Connection, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, path::Path};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    op: String,
    revision: Option<u64>,
    change: Option<u64>,
    batch: Option<String>,
    items: Option<Vec<Item>>,
    ids: Option<Vec<i64>>,
    plan: Option<String>,
    enabled: Option<bool>,
    pauses: Option<bool>,
    external: Option<bool>,
    automatic: Option<bool>,
    fillers: Option<bool>,
    repeats: Option<bool>,
    #[serde(default)]
    cleanup: crate::manuscript::Strength,
    enhance: Option<bool>,
    style: Option<String>,
    #[serde(rename = "minMs")]
    min_ms: Option<u64>,
    #[serde(rename = "keepMs")]
    keep_ms: Option<u64>,
}
#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct Item {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tail: Option<(u64, String)>,
    kind: String,
    operation: PatchOperation,
}

pub(super) struct Entry {
    generated: bool,
    original: String,
    id: i64,
    anchor: Vec<u8>,
    item: Item,
    status: String,
    revision: u64,
    change: u64,
}
fn invalid() -> Error {
    Error::new("INVALID_ARGUMENT", "请检查建议分类、版本、批次及所选条目。")
}
fn conflict() -> Error {
    Error::new(
        "VERSION_CONFLICT",
        "建议已处理或原话发生变化，请刷新后重新确认。",
    )
}

// An identical string elsewhere must never become the target of a stale suggestion.
fn locate(doc: &Manuscript, op: &PatchOperation) -> Result<(Vec<u8>, u64, String)> {
    let (at, to) = match op {
        PatchOperation::Pause { at, .. }
        | PatchOperation::Delete { at, .. }
        | PatchOperation::Replace { at, .. } => (at, None),
        PatchOperation::Move { at, before, .. } => (at, before.as_ref()),
    };
    let words = doc.suggestion_words(at)?;
    let frame = if let PatchOperation::Pause { gap, keep, .. } = op {
        doc.pause_patch(at, *gap, *keep)?.before_frame
    } else {
        words[0].start_frame
    };
    let mut hash = Sha256::new();
    for group in [Some(words), to.map(|q| doc.quote(q)).transpose()?]
        .into_iter()
        .flatten()
    {
        hash.update((group.len() as u64).to_le_bytes());
        for w in group {
            hash.update(serde_json::to_vec(&(
                &w.id,
                &w.source_id,
                &w.word_id,
                w.source_start_frame,
                w.source_end_frame,
                &w.text,
            ))?);
        }
    }
    Ok((
        hash.finalize().to_vec(),
        frame,
        words.iter().map(|w| w.text.as_str()).collect(),
    ))
}

impl Entry {
    pub(super) fn extend_filler(
        &self,
        doc: &Manuscript,
        op: &PatchOperation,
        ranges: &mut [crate::wave::Range],
    ) -> Result<()> {
        let Some((tail, id)) = &self.item.tail else {
            return Ok(());
        };
        let stale = || Error::new("STALE_TEXT_RANGE", "犹豫音附近已变化，请重新分析。");
        let (word, next) = doc.filler_pair(op).ok_or_else(stale)?;
        let [range] = ranges else { return Err(stale()) };
        if !self.generated
            || self.item.kind != "filler"
            || &next.id != id
            || range.end != word.end_frame
            || *tail >= next.start_frame - range.end
        {
            return Err(stale());
        }
        range.end += tail;
        Ok(())
    }
    // Record only targets resolved against the unedited batch. Never use this
    // fallback on list/refresh, or to repair a stale target from another editor.
    pub(super) fn batch_target(&self, doc: &Manuscript) -> Result<Option<(String, usize)>> {
        if !self.generated {
            return Ok(None);
        }
        let op = self.resolve(doc)?.0;
        let at = match &op {
            PatchOperation::Delete { at, .. } | PatchOperation::Pause { at, .. } => at,
            _ => return Ok(None),
        };
        let words = doc.suggestion_words(at)?;
        Ok(Some((words[0].id.clone(), words.len())))
    }

    pub(super) fn resolve_in_batch(
        &self,
        doc: &Manuscript,
        target: Option<&(String, usize)>,
    ) -> Result<PatchOperation> {
        if let Ok((op, _)) = self.resolve(doc) {
            return Ok(op);
        }
        let (id, len) = target.ok_or_else(conflict)?;
        let mut op = self.item.operation.clone();
        match &mut op {
            PatchOperation::Delete { at, .. } | PatchOperation::Pause { at, .. } => {
                *at = doc.relocated_quote(id, *len).ok_or_else(conflict)?;
            }
            _ => return Err(conflict()),
        }
        if locate(doc, &op)?.0 != self.anchor {
            return Err(conflict());
        }
        Ok(op)
    }

    // Paragraph numbers are presentation references. If they shifted,
    // allow only a unique global match with exactly the same source identity.
    pub(super) fn resolve(&self, doc: &Manuscript) -> Result<(PatchOperation, u64)> {
        let op = &self.item.operation;
        let position = |candidate: &PatchOperation| {
            locate(doc, candidate)
                .ok()
                .filter(|l| l.0 == self.anchor)
                .map(|l| l.1)
        };
        if let Some(frame) = position(op) {
            return Ok((op.clone(), frame));
        }
        if op.scoped() {
            let global = op.unscoped();
            if let Some(frame) = position(&global) {
                return Ok((global, frame));
            }
        }
        Err(conflict())
    }
}
fn update(db: &Connection, rows: &[Entry], status: &str) -> Result<()> {
    for row in rows {
        if db.execute(
            "UPDATE edit_suggestions SET status=?1 WHERE id=?2 AND anchor=?3 AND status='pending'",
            params![status, row.id, row.anchor],
        )? != 1
        {
            return Err(conflict());
        }
    }
    Ok(())
}
pub(super) fn accept(db: &Connection, path: &Path, rows: &[Entry]) -> Result<()> {
    update(db, rows, "accepted")?;
    snapshots::before_suggestions(db, path)
}

fn entries(db: &Connection) -> Result<Vec<Entry>> {
    if !snapshots::exists(db, "edit_suggestions")? {
        return Ok(vec![]);
    }
    let mut stmt=db.prepare("SELECT id,anchor,item,status,revision,change_no,original,batch FROM edit_suggestions WHERE status!='superseded' ORDER BY id")?;
    let mut cursor = stmt.query([])?;
    let mut result = Vec::new();
    while let Some(r) = cursor.next()? {
        result.push(Entry {
            generated: r
                .get::<_, String>(7)?
                .strip_prefix("fine-")
                .is_some_and(|suffix| {
                    let mut parts = suffix.split('-');
                    parts.next().is_some_and(|p| p.parse::<u64>().is_ok())
                        && parts.next().is_some_and(|p| p.parse::<u64>().is_ok())
                        && parts.next().is_some_and(|p| {
                            (1..=32).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_hexdigit())
                        })
                        && parts.next().is_none()
                }),
            original: r.get(6)?,
            id: r.get(0)?,
            anchor: r.get(1)?,
            item: serde_json::from_str(&r.get::<_, String>(2)?)?,
            status: r.get(3)?,
            revision: r.get::<_, i64>(4)? as u64,
            change: r.get::<_, i64>(5)? as u64,
        });
    }
    Ok(result)
}

impl Store {
    pub fn suggestions(&self, input: Value, output: Option<&Path>) -> Result<Value> {
        if output.is_none() {
            match input["op"].as_str() {
                Some("fine_status" | "fine_stop") => return self.fine_status(&input),
                Some("fine") => return self.prepare_fine(input)?(),
                _ => {}
            }
        }
        if input["op"] == "analyze" && output.is_none() {
            return self.prepare_analysis(input)?();
        }
        let req: Request = serde_json::from_value(input).map_err(|_| invalid())?;
        self.review_request(req, output, None)
    }
    // Decode and run VAD outside the database transaction and the device lease.
    // The caller reacquires the lease before saving, then we recheck the version.
    pub(crate) fn prepare_analysis(
        &self,
        input: Value,
    ) -> Result<impl FnOnce() -> Result<Value> + '_> {
        let mut req: Request = serde_json::from_value(input).map_err(|_| invalid())?;
        if req.op != "analyze" {
            return Err(invalid());
        }
        let mut db = self.connect(false)?;
        let tx = db.transaction()?;
        let snapshot = Self::read(&tx)?.current.with_routes();
        let (revision, change) = (snapshot.revision, snapshot.change);
        check_manuscript_version(
            &snapshot,
            req.revision.ok_or_else(invalid)?,
            req.change.ok_or_else(invalid)?,
        )?;
        let (min, keep) = req.timing()?;
        let doc = Self::manuscript_from(&tx, &snapshot)?;
        tx.commit()?;
        let cache = crate::pcm_cache::directory(&self.0);
        let mut detector = super::speech_jobs::quiet::Detector::new();
        let sequence = snapshot.draft.project_sequence(&snapshot.assets)?;
        let (enhancement, scores) =
            doc.cleanup_scores(req.cleanup, detector.profiles(), req.enhance == Some(true));
        let candidates = doc.fine_edit(min, keep, req.cleanup, scores, |left, right, keep| {
            let Some(asset) = snapshot.assets.iter().find(|a| a.id == left.source_id) else {
                return Ok(None);
            };
            if asset.media.tracks.len() != 1 || !sequence.mutes.is_empty() {
                return Ok(None);
            }
            detector.pause(&cache, asset, left, right, keep)
        })?;

        let vad_ready = detector.ready();
        let checks = detector.checks;
        req.op = "submit".into();
        let items: Vec<_> = candidates
            .into_iter()
            .map(|(kind, operation)| Item {
                tail: (enhancement == "active" && kind == "filler" && sequence.mutes.is_empty())
                    .then(|| {
                        let (word, next) = doc.filler_pair(&operation)?;
                        let asset = snapshot.assets.iter().find(|a| a.id == word.source_id)?;
                        let tail =
                            super::speech_jobs::quiet::filler_tail(&cache, asset, word, next)?;
                        Some((tail, next.id.clone()))
                    })
                    .flatten(),
                kind: kind.into(),
                operation,
            })
            .collect();
        let digest = Sha256::digest(serde_json::to_vec(&items)?);
        req.batch = Some(format!(
            "fine-{revision}-{change}-{:x}",
            u128::from_le_bytes(digest[..16].try_into().unwrap())
        ));
        let calibrated = items.iter().filter(|i| i.tail.is_some()).count();
        req.items = Some(items);

        Ok(move || {
            let mut result = self.review_request(req, None, Some(vad_ready))?;
            result["calibratedFillers"] = calibrated.into();
            result["enhancement"] = enhancement.into();
            result["vadReady"] = vad_ready.into();
            result["alignmentChecks"] = checks.into();
            Ok(result)
        })
    }

    fn review_request(
        &self,
        req: Request,
        output: Option<&Path>,
        verified: Option<bool>,
    ) -> Result<Value> {
        let generated = verified.is_some();
        let mut db = self.connect(false)?;
        let tx =
            db.transaction_with_behavior(if matches!(req.op.as_str(), "submit" | "dismiss") {
                TransactionBehavior::Immediate
            } else {
                TransactionBehavior::Deferred
            })?;
        let snapshot = Self::read(&tx)?.current.with_routes();
        let revision = snapshot.revision;
        let change = snapshot.change;
        if output.is_some() && req.op != "preview" {
            return Err(invalid());
        }
        if req.op != "list" {
            check_manuscript_version(
                &snapshot,
                req.revision.ok_or_else(invalid)?,
                req.change.ok_or_else(invalid)?,
            )?;
        }
        if req.op == "smooth" {
            let enabled = req.enabled.ok_or_else(invalid)?;
            tx.commit()?;
            let result = self.write_main_edit("desktop", None, |state, _| {
                check_manuscript_version(&state.current, revision, change)?;
                let mut draft = state.current.draft.clone();
                let mut sequence = draft.project_sequence(&state.current.assets)?.into_owned();
                if sequence.smooth == enabled {
                    return Ok(false);
                }
                sequence.smooth = enabled;
                draft.main_sequence = Some(sequence);
                state.apply(draft);
                Ok(true)
            })?;
            return Ok(json!({"revision":result.revision,"change":result.change,"smooth":enabled}));
        }
        if req.op == "submit" {
            let batch = req
                .batch
                .filter(|s| !s.trim().is_empty() && s.len() <= 128)
                .ok_or_else(invalid)?;
            let items = req
                .items
                .filter(|v| generated || (!v.is_empty() && v.len() <= 100))
                .ok_or_else(invalid)?;
            let doc = Self::manuscript_from(&tx, &snapshot)?;
            let types = dictionary()?;
            let total = snapshot
                .draft
                .project_sequence(&snapshot.assets)?
                .frame_count();
            tx.execute_batch("CREATE TABLE IF NOT EXISTS edit_suggestions(id INTEGER PRIMARY KEY,batch TEXT NOT NULL,anchor BLOB NOT NULL,item TEXT NOT NULL,status TEXT NOT NULL,revision INTEGER NOT NULL,change_no INTEGER NOT NULL,original TEXT NOT NULL);CREATE INDEX IF NOT EXISTS suggestion_batch ON edit_suggestions(batch)")?;
            let mut stmt = tx.prepare(
                "SELECT item,revision,change_no FROM edit_suggestions WHERE batch=?1 ORDER BY id",
            )?;
            let old = stmt
                .query_map([&batch], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)? as u64,
                        r.get::<_, i64>(2)? as u64,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            drop(stmt);
            if generated {
                // Replace obsolete generated candidates without changing existing IDs or
                // making a concurrent approval refer to different audio.
                let current: HashSet<String> = items
                    .iter()
                    .map(serde_json::to_string)
                    .collect::<serde_json::Result<_>>()?;
                for row in entries(&tx)? {
                    if row.status == "pending"
                        && row.generated
                        && row.revision == revision
                        && row.change == change
                        && !current.contains(&serde_json::to_string(&row.item)?)
                    {
                        update(&tx, &[row], "superseded")?;
                    }
                }
            }
            let mut count = 0;
            let mut direct = HashSet::new();
            if !generated && !old.is_empty() && old.len() != items.len() {
                return Err(conflict());
            }
            for (n, item) in items.iter().enumerate() {
                let data = serde_json::to_string(item)?;
                if !generated
                    && (item.tail.is_some()
                        || matches!(item.operation, PatchOperation::Pause { .. })
                        || item.kind == "pause")
                {
                    return Err(invalid());
                }
                if !types["types"].as_array().unwrap().iter().any(|t| {
                    t["code"] == item.kind
                        && t["scope"] == "source"
                        && t["code"] != "keep"
                        && (t["requiresNote"] != true || item.operation.reason().is_some())
                }) || data.len() > 65536
                {
                    return Err(invalid());
                }
                if !generated && let Some(previous) = old.get(n) {
                    if previous != &(data, revision, change) {
                        return Err(conflict());
                    }
                    continue;
                }
                doc.resolve_patch(&item.operation, total)?;
                let (anchor, _, original) = locate(&doc, &item.operation)?;
                let existing = if generated {
                    tx.query_row(
                        "SELECT max(id) FROM edit_suggestions WHERE anchor=?1 AND item=?2 AND status IN ('pending','dismissed')",
                        params![anchor, data], |r| r.get::<_, Option<i64>>(0),
                    )?
                } else {
                    None
                };
                let id = if let Some(id) = existing {
                    id
                } else {
                    count += 1;
                    tx.execute("INSERT INTO edit_suggestions(batch,anchor,item,status,revision,change_no,original) VALUES(?1,?2,?3,'pending',?4,?5,?6)",params![batch,anchor,data,revision as i64,change as i64,original])?;
                    tx.last_insert_rowid()
                };
                if verified == Some(true) && req.automatic == Some(true) {
                    let eligible = match &item.operation {
                        PatchOperation::Pause { .. } => true,
                        PatchOperation::Delete { at, .. } => {
                            let words = doc.suggestion_words(at)?;
                            ((item.kind == "filler" && req.fillers == Some(true))
                                || (item.kind == "repeated_start" && req.repeats == Some(true)))
                                && words.iter().all(|w| {
                                    w.character_timed
                                        && !w.partial
                                        && w.end_frame > w.start_frame
                                        && w.clip_id == words[0].clip_id
                                })
                                && snapshot.assets.iter().any(|a| {
                                    a.id == words[0].source_id && a.media.tracks.len() == 1
                                })
                                && snapshot
                                    .draft
                                    .project_sequence(&snapshot.assets)?
                                    .mutes
                                    .is_empty()
                        }
                        _ => false,
                    };
                    if eligible {
                        direct.insert(id);
                    }
                }
            }
            let mut result = json!({"batch":batch,"count":if generated{count}else{items.len()},"revision":revision,"change":change});
            if generated {
                result["appliedCount"] = 0.into();
                result["savedMs"] = 0.into();
            }
            let mut selected = Vec::new();
            if !direct.is_empty() {
                for row in entries(&tx)? {
                    if direct.contains(&row.id) && row.status == "pending" {
                        let frame = row.resolve(&doc)?.1;
                        selected.push((frame, row));
                    }
                }
            }
            tx.commit()?;
            if !selected.is_empty() {
                // Resolve from the end so earlier source offsets stay stable.
                selected.sort_by_key(|(frame, _)| std::cmp::Reverse(*frame));
                let rows: Vec<_> = selected.into_iter().map(|(_, row)| row).collect();
                let patch = || Patch {
                    base_revision: revision,
                    base_change: change,
                    operations: rows.iter().map(|r| r.item.operation.clone()).collect(),
                };
                let preview = self.run_patch(patch(), false, None, None, Some(&rows))?;
                let applied = self.run_patch(
                    patch(),
                    false,
                    Some(preview["plan"].as_str().ok_or_else(invalid)?),
                    None,
                    Some(&rows),
                )?;
                result["revision"] = applied["revision"].clone();
                result["change"] = applied["change"].clone();
                result["appliedCount"] = rows.len().into();
                result["savedMs"] = (applied["beforeMs"]
                    .as_u64()
                    .unwrap_or_default()
                    .saturating_sub(applied["afterMs"].as_u64().unwrap_or_default()))
                .into();
            }
            return Ok(result);
        }
        let mut rows = entries(&tx)?;
        if req.op == "list" {
            if req.external == Some(true) {
                rows.retain(|row| !row.generated);
            }
            let mut items = Vec::new();
            if !rows.is_empty() {
                let doc = Self::manuscript_from(&tx, &snapshot)?;

                for row in rows {
                    let pos = if row.status == "pending" {
                        row.resolve(&doc).ok().map(|(_, frame)| frame)
                    } else {
                        None
                    };
                    let text = row.original;
                    let status = if row.status == "pending" && pos.is_none() {
                        "stale"
                    } else {
                        &row.status
                    };
                    items.push(json!({"id":row.id,"kind":row.item.kind,"operation":row.item.operation,"original":text,"status":status,"frame":pos,"relocated":pos.is_some()&&(row.revision!=revision||row.change!=change)}));
                }
            }
            return Ok(
                json!({"revision":revision,"change":change,"smooth":snapshot.draft.main_sequence.as_ref().is_some_and(|s|s.smooth),"items":items}),
            );
        }
        let ids = req
            .ids
            .filter(|v| !v.is_empty() && v.len() <= 100)
            .ok_or_else(invalid)?;
        let selected = ids.iter().copied().collect::<HashSet<_>>();
        rows.retain(|r| selected.contains(&r.id) && r.status == "pending");
        if rows.len() != ids.len() {
            return Err(conflict());
        }
        if req.op == "dismiss" {
            update(&tx, &rows, "dismissed")?;
            tx.commit()?;
            return Ok(json!({"revision":revision,"change":change,"ids":ids}));
        }
        let plan = match req.op.as_str() {
            "apply" => Some(req.plan.as_deref().ok_or_else(invalid)?),
            "preview" => None,
            _ => return Err(invalid()),
        };
        tx.commit()?;
        let operations = rows.iter().map(|r| r.item.operation.clone()).collect();
        self.run_patch(
            Patch {
                base_revision: revision,
                base_change: change,
                operations,
            },
            false,
            plan,
            output,
            Some(&rows),
        )
    }

    pub(crate) fn suggestion_audio(&self, input: Value, edited: bool) -> Result<Vec<u8>> {
        if input["op"] != "preview" || input["ids"].as_array().is_none_or(|ids| ids.len() != 1) {
            return Err(invalid());
        }
        let dir = tempfile::tempdir().map_err(|_| invalid())?;
        let path = dir.path().join("compare");
        self.suggestions(input, Some(&path))?;
        std::fs::read(path.join(if edited {
            "01-after.wav"
        } else {
            "01-before.wav"
        }))
        .map_err(|_| Error::new("OUTPUT_IO", "无法读取剪口试听。"))
    }
}

pub(super) fn bind_review(hash: &mut Sha256, rows: &[Entry]) {
    hash.update(b"suggestions");
    for row in rows {
        hash.update(row.id.to_le_bytes());
        hash.update(&row.anchor);
        if let Some((n, id)) = &row.item.tail {
            hash.update(n.to_le_bytes());
            hash.update(id.as_bytes());
        }
    }
}

impl Request {
    fn timing(&self) -> Result<(u64, u64)> {
        let (min, keep) = match self.style.as_deref().unwrap_or("natural") {
            "natural" => (1500, 700),
            "compact" => (1000, 450),
            "custom" => (
                self.min_ms.ok_or_else(invalid)?,
                self.keep_ms.ok_or_else(invalid)?,
            ),
            _ => return Err(invalid()),
        };
        if !(600..=10000).contains(&min) || !(250..=min - 200).contains(&keep) {
            return Err(invalid());
        }
        Ok((min, keep))
    }
}
