//! One immutable import request per new project. The speech queue owns all work.
use super::{
    error::{Error, Result},
    snapshots,
    store::{State, Store},
};
use rusqlite::{Connection, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize, Clone, Copy, Debug)]
#[serde(deny_unknown_fields)]
pub(crate) struct Plan {
    pub transcribe: bool,
    pub punctuate: bool,
    pub align: bool,
    pub fillers: bool,
    pub repeats: bool,
    pub pauses: bool,
    pub enhance: bool,
}
impl Plan {
    fn fine(self) -> bool {
        self.fillers || self.repeats || self.pauses
    }
    pub(crate) fn parse(input: Value) -> Result<Self> {
        let invalid = || Error::new("INVALID_ARGUMENT", "请检查处理开关及其依赖。");
        let p: Self = serde_json::from_value(input).map_err(|_| invalid())?;
        if (p.fine() && !p.align)
            || ((p.align || p.punctuate) && !p.transcribe)
            || (p.enhance && !p.fillers)
        {
            return Err(invalid());
        }
        Ok(p)
    }
}
pub(super) fn read(db: &Connection) -> Result<Option<Plan>> {
    if !snapshots::exists(db, "import_plan")? {
        return Ok(None);
    }
    let data: String = db.query_row("SELECT data FROM import_plan WHERE id=1", [], |r| r.get(0))?;
    Ok(Some(serde_json::from_str(&data).map_err(|_| {
        Error::new("INVALID_ARGUMENT", "无法读取处理计划。")
    })?))
}
// A host may serialize just the final edit against its active device lease.
pub(crate) type Save<'a> = Box<dyn FnOnce() -> Result<Value> + 'a>;
pub(crate) type Gate<'a> = dyn for<'b> Fn(Save<'b>) -> Result<Value> + 'a;
impl Store {
    pub fn validate_processing(input: Value) -> Result<bool> {
        Ok(Plan::parse(input)?.transcribe)
    }
    pub(crate) fn install_processing(&self, input: Value) -> Result<()> {
        let plan = Plan::parse(input.clone())?;
        let mut db = self.connect(false)?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let state = Self::read(&tx)?.current;
        let phase = if !plan.transcribe {
            "off"
        } else if plan.fine()
            && !state.assets.is_empty()
            && !state.assets.iter().any(|a| a.supports_fine())
        {
            "multitrack"
        } else {
            "speech"
        };
        tx.execute_batch("CREATE TABLE import_plan(id INTEGER PRIMARY KEY,data TEXT NOT NULL,phase TEXT NOT NULL,expected INTEGER NOT NULL)")?;
        tx.execute(
            "INSERT INTO import_plan VALUES(1,?1,?2,?3)",
            params![input.to_string(), phase, state.change as i64],
        )?;
        tx.commit()?;
        Ok(())
    }
    pub(crate) fn peek_processing(path: &std::path::Path) -> Result<Value> {
        let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        Self::processing_from(db)
    }
    fn legacy_progress(db: &Connection) -> Result<Value> {
        if !snapshots::exists(db, "speech_chunks")? {
            return Ok(json!({"phase":"legacy"}));
        }
        Ok(json!({"phase":"legacy","jobs":Self::speech_status_from(db)?}))
    }
    pub fn processing_status(&self) -> Result<Value> {
        Self::processing_from(self.connect(false)?)
    }
    fn processing_from(mut db: Connection) -> Result<Value> {
        let tx = db.transaction()?;
        let Some(plan) = read(&tx)? else {
            return Self::legacy_progress(&tx);
        };
        let phase: String =
            tx.query_row("SELECT phase FROM import_plan WHERE id=1", [], |r| r.get(0))?;
        let jobs = Self::speech_status_from(&tx)?;
        let fine = Self::fine_status_from(&tx, &json!({"op":"fine_status"}))?;
        Ok(json!({"phase":phase,"plan":plan,"jobs":jobs,"fine":fine}))
    }
    // Only publications by the original automatic queue advance the expected version.
    pub(super) fn publish_speech(
        &self,
        change: impl FnOnce(&mut State, &Transaction<'_>) -> Result<bool>,
    ) -> Result<super::model::Snapshot> {
        self.write_transaction(|state, tx| {
            let before = state.current.change;
            let changed = change(state, tx)?;
            if changed && snapshots::exists(tx, "import_plan")? {
                tx.execute(
                    "UPDATE import_plan SET expected=expected+1 WHERE expected=?1 AND phase='speech'",
                    [before as i64],
                )?;
            }
            Ok(changed)
        })
    }
    pub(super) fn finish_import(
        &self,
        db: &Connection,
        gate: Option<&Gate<'_>>,
    ) -> Result<Option<(u64, u64)>> {
        let Some(plan) = read(db)? else {
            return Ok(None);
        };
        let (phase, expected): (String, u64) =
            db.query_row("SELECT phase,expected FROM import_plan", [], |r| {
                Ok((r.get(0)?, r.get::<_, i64>(1)? as u64))
            })?;
        if phase != "speech" {
            return Ok(None);
        }
        let blocked:bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM speech_pauses) OR EXISTS(
                SELECT 1 FROM speech_chunks WHERE status IN ('queued','running','cancelled') OR (status='failed' AND cues='[]'))",
            [],
            |row| row.get(0),
        )?;
        if blocked {
            return Ok(None);
        }
        let state = self.snapshot()?;
        let reason = if !plan.fine() {
            "done"
        } else if expected != state.change {
            "edited"
        } else if state.assets.is_empty()
            || !db.query_row(
                "SELECT EXISTS(SELECT 1 FROM speech_chunks WHERE status='done')",
                [],
                |r| r.get::<_, bool>(0),
            )?
        {
            return Ok(None);
        } else if !state.assets.iter().any(|a| a.supports_fine()) {
            "multitrack"
        } else {
            ""
        };
        if !reason.is_empty() {
            db.execute(
                "UPDATE import_plan SET phase=?1 WHERE phase='speech'",
                [reason],
            )?;
            return Ok(None);
        }
        let input = json!({
            "op":"fine","revision":state.revision,"change":expected,"fillers":plan.fillers,
            "repeats":plan.repeats,"pauses":plan.pauses,"enhance":plan.enhance,"cleanup":"balanced"
        });
        let result = self
            .prepare_import_fine(input)
            .and_then(|commit| match gate {
                Some(run) => run(Box::new(commit)),
                None => commit(),
            });
        match result {
            Ok(result) => Ok(Some((
                result["revision"].as_u64().unwrap_or(state.revision),
                result["change"].as_u64().unwrap_or(expected),
            ))),
            Err(e) => {
                let phase = match e.code {
                    "FINE_STOPPED" => "stopped",
                    "VERSION_CONFLICT" | "EDIT_BUSY" => "edited",
                    "FINE_BUSY" => return Ok(None),
                    _ => "failed",
                };
                db.execute(
                    "UPDATE import_plan SET phase=?1 WHERE phase='speech'",
                    [phase],
                )?;
                if phase == "failed" {
                    return Err(e);
                }
                Ok(None)
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn requires_alignment_for_cuts() {
        let mut p = json!({"transcribe":true,"align":false,"punctuate":true,"fillers":false,"pauses":false,"enhance":false,"repeats":false});
        assert!(Plan::parse(p.clone()).is_ok());
        p["repeats"] = true.into();
        assert!(Plan::parse(p).is_err());
    }
    #[test]
    fn import_only_follows_own_writes_and_respects_pause_and_restart() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("processing.podedit");
        let store = Store::create_empty(&path).unwrap();
        assert_eq!(store.processing_status().unwrap()["phase"], "legacy");
        store.install_processing(json!({"transcribe":true,"align":true,"punctuate":true,"fillers":true,"pauses":true,"enhance":false,"repeats":true})).unwrap();
        let db = store.connect(false).unwrap();
        super::super::speech_jobs::initialize(&db).unwrap();
        let expected = || {
            db.query_row("SELECT expected FROM import_plan", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap()
        };
        let before = expected();
        store.publish_speech(|_, _| Ok(true)).unwrap();
        assert_eq!(expected(), before + 1);
        store.write_transaction(|_, _| Ok(true)).unwrap();
        store.publish_speech(|_, _| Ok(true)).unwrap();
        assert_eq!(expected(), before + 1);
        let reopened = Store::open(&path).unwrap();
        db.execute("INSERT INTO speech_pauses VALUES('a',0)", [])
            .unwrap();
        reopened.finish_import(&db, None).unwrap();
        assert_eq!(reopened.processing_status().unwrap()["phase"], "speech");
        db.execute("DELETE FROM speech_pauses", []).unwrap();
        db.execute("INSERT INTO speech_chunks(asset,stream,start_us,end_us,source,cues,status) VALUES ('a',0,0,1,'s','[]','failed')",[]).unwrap();
        reopened.finish_import(&db, None).unwrap();
        assert_eq!(reopened.processing_status().unwrap()["phase"], "speech");
        db.execute("UPDATE speech_chunks SET cues='{}'", [])
            .unwrap();
        reopened.finish_import(&db, None).unwrap();
        assert_eq!(reopened.processing_status().unwrap()["phase"], "edited");
        assert_eq!(
            reopened.processing_status().unwrap()["fine"]["phase"],
            "idle"
        );
    }
}
