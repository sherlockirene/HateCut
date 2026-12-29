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
        } else if plan.fine() && state.assets.iter().any(|a| a.media.tracks.len() != 1) {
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
    pub fn processing_status(&self) -> Result<Value> {
        let db = self.connect(false)?;
        let Some(plan) = read(&db)? else {
            return Ok(json!({"phase":"legacy"}));
        };
        let phase: String = db.query_row("SELECT phase FROM import_plan", [], |r| r.get(0))?;
        let jobs = self.speech_status()?;
        let fine = self.fine_status(&json!({"op":"fine_status"}))?;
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
    pub(super) fn finish_import(&self, db: &Connection) -> Result<Option<(u64, u64)>> {
        let Some(plan) = read(db)? else {
            return Ok(None);
        };
        let (phase, expected): (String, u64) =
            db.query_row("SELECT phase,expected FROM import_plan", [], |r| {
                Ok((r.get(0)?, r.get::<_, i64>(1)? as u64))
            })?;
        if phase!="speech" || db.query_row("SELECT EXISTS(SELECT 1 FROM speech_pauses) OR EXISTS(SELECT 1 FROM speech_chunks WHERE status IN ('queued','running','failed','cancelled'))",[],|r|r.get::<_,bool>(0))?{return Ok(None)}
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
        } else if state.assets.iter().any(|a| a.media.tracks.len() != 1) {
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
        let input = json!({"op":"fine","revision":state.revision,"change":expected,"fillers":plan.fillers,"repeats":plan.repeats,"pauses":plan.pauses,"enhance":plan.enhance,"cleanup":"balanced"});
        let result = self.prepare_import_fine(input).and_then(|commit| commit());
        match result {
            Ok(result) => Ok(Some((
                result["revision"].as_u64().unwrap_or(state.revision),
                result["change"].as_u64().unwrap_or(expected),
            ))),
            Err(e) => {
                let phase = match e.code {
                    "FINE_STOPPED" => "stopped",
                    "VERSION_CONFLICT" => "edited",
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
}
