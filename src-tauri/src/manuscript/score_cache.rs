//! Only model probabilities are reusable. Word boundaries, marks and edit
//! decisions are re-evaluated by the caller on every pass.
use rusqlite::{Connection, params};
use sha2::{Digest, Sha256};
use std::collections::HashMap;

type Key = [u8; 32];
const LIMIT: usize = 8192;

#[derive(Default)]
pub(super) struct Windows {
    entries: HashMap<Key, Vec<f32>>,
    fresh: Vec<Key>,
    pub hits: usize,
    pub misses: usize,
}

impl Windows {
    pub fn load(db: Option<&Connection>) -> Self {
        let mut cache = Self::default();
        if let Some(db) = db {
            let _ = cache.read(db);
        }
        cache
    }

    fn read(&mut self, db: &Connection) -> rusqlite::Result<()> {
        let mut stmt = db.prepare("SELECT digest, scores FROM fine_scores WHERE length(digest)=32 AND length(scores)<=4096 ORDER BY rowid DESC LIMIT ?1")?;
        let mut rows = stmt.query([LIMIT as i64])?;
        while let Some(row) = rows.next()? {
            let key: Key = row.get(0)?;
            let bytes: Vec<u8> = row.get(1)?;
            if bytes.len().is_multiple_of(4) {
                let scores = bytes
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .map(|v| f32::from_le_bytes(*v))
                    .collect();
                self.entries.insert(key, scores);
            }
        }
        Ok(())
    }

    pub fn predict(
        &mut self,
        ids: &[i64],
        run: impl FnOnce() -> crate::live::Result<Vec<f32>>,
    ) -> crate::live::Result<Vec<f32>> {
        let mut hash = Sha256::new();
        hash.update(b"cleanup-v1");
        hash.update(crate::components::cleanup::VERSION);
        for id in ids {
            hash.update(id.to_le_bytes());
        }
        let key: Key = hash.finalize().into();
        if let Some(scores) = self.entries.get(&key)
            && valid(scores, ids.len())
        {
            self.hits += 1;
            return Ok(scores.clone());
        }
        self.misses += 1;
        let scores = run()?;
        if valid(&scores, ids.len()) && self.fresh.len() < LIMIT {
            self.fresh.push(key);
            self.entries.insert(key, scores.clone());
        }
        Ok(scores)
    }

    pub fn save(&self, db: &Connection) -> rusqlite::Result<()> {
        if self.fresh.is_empty() {
            return Ok(());
        }
        let tx = db.unchecked_transaction()?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS fine_scores(digest BLOB PRIMARY KEY, scores BLOB NOT NULL)",
        )?;
        {
            let mut stmt = tx.prepare("INSERT OR REPLACE INTO fine_scores VALUES (?1,?2)")?;
            for key in &self.fresh {
                let bytes: Vec<_> = self.entries[key]
                    .iter()
                    .flat_map(|n| n.to_le_bytes())
                    .collect();
                stmt.execute(params![key, bytes])?;
            }
        }
        tx.execute("DELETE FROM fine_scores WHERE rowid IN (SELECT rowid FROM fine_scores ORDER BY rowid DESC LIMIT -1 OFFSET ?1)",[LIMIT as i64])?;
        tx.commit()
    }
}

fn valid(scores: &[f32], n: usize) -> bool {
    scores.len() == n && scores.iter().all(|v| (0.0..=1.0).contains(v))
}

#[test]
fn exact_context_only_and_corruption_falls_back() {
    let db = Connection::open_in_memory().unwrap();
    let ids = [101, 125, 102];
    let mut cache = Windows::load(Some(&db));
    let _ = cache.predict(&ids, || Ok(vec![0.25; 3])).unwrap();
    cache.save(&db).unwrap();
    let mut cache = Windows::load(Some(&db));
    assert_eq!(
        cache.predict(&ids, || panic!("duplicate")).unwrap(),
        vec![0.25; 3]
    );
    cache
        .predict(&[101, 126, 102], || Ok(vec![0.9; 3]))
        .unwrap();
    assert_eq!((cache.hits, cache.misses), (1, 1));
    db.execute("UPDATE fine_scores SET scores=x'ff'", [])
        .unwrap();
    assert_eq!(
        Windows::load(Some(&db))
            .predict(&ids, || Ok(vec![0.7; 3]))
            .unwrap(),
        vec![0.7; 3]
    );
}
