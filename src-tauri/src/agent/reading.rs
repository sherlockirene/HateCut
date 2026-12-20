//! Local, read-only manuscript editions. No editing revision or agent progress is rebased here.
use super::{Paths, hex, identity, io, skill_version::checked_directory, write_file};
use crate::live::{Error, Result, Store};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, VecDeque},
    fs,
    io::Write,
    path::Path,
};

#[derive(Default, Serialize, Deserialize)]
struct Library {
    saved: Option<Checkpoint>,
    active: Option<Edition>,
}
#[derive(Serialize, Deserialize)]
struct Checkpoint {
    id: String,
    hashes: Vec<String>,
    last_len: usize,
    notes: Value,
}
#[derive(Serialize, Deserialize)]
struct Edition {
    id: String,
    revision: u64,
    change: u64,
    hashes: Vec<String>,
    last_len: usize,
    paragraphs: Vec<(usize, usize, String)>,
    removed: Vec<usize>,
    moved: Vec<(usize, usize)>,
    next: usize,
    total: usize,
}

fn stale() -> Error {
    Error::new(
        "STALE_READING",
        "阅读批次已更新，请先检查 agent read --stage status。",
    )
}
fn invalid() -> Error {
    Error::new("INVALID_ARGUMENT", "请检查阅读批次、分页和保存参数。")
}

impl Edition {
    fn freeze(doc: Value, prior: Option<&Checkpoint>) -> Result<Self> {
        let mut available: HashMap<&str, VecDeque<usize>> = HashMap::new();
        if let Some(old) = prior {
            for (i, hash) in old.hashes.iter().enumerate() {
                available.entry(hash).or_default().push_back(i + 1);
            }
        }
        let mut hashes = Vec::new();
        let mut paragraphs = Vec::new();
        let mut moved = Vec::new();
        let mut total = 0;
        let mut last_len = 0;
        for (i, p) in doc["paragraphs"]
            .as_array()
            .ok_or_else(invalid)?
            .iter()
            .enumerate()
        {
            let text = p["text"].as_str().ok_or_else(invalid)?;
            last_len = text.chars().count();
            let hash = hex(&Sha256::digest(text.as_bytes()));
            let index = i + 1;
            if let Some(old) = available
                .get_mut(hash.as_str())
                .and_then(VecDeque::pop_front)
            {
                if old != index {
                    moved.push((old, index));
                }
            } else {
                // The last ASR paragraph often grows in place. Reuse its prefix only
                // when both the position and the old text are still accounted for.
                let mut offset = 0;
                if let Some(old) = prior
                    && index == old.hashes.len()
                    && last_len > old.last_len
                {
                    let prefix: String = text.chars().take(old.last_len).collect();
                    let key = &old.hashes[index - 1];
                    if hex(&Sha256::digest(prefix.as_bytes())) == *key
                        && let Some(queue) = available.get_mut(key.as_str())
                        && queue.back() == Some(&index)
                    {
                        queue.pop_back();
                        offset = old.last_len;
                    }
                }
                total += last_len - offset;
                paragraphs.push((index, offset, text.chars().skip(offset).collect()));
            }
            hashes.push(hash);
        }
        let mut removed: Vec<_> = available.into_values().flatten().collect();
        removed.sort_unstable();
        Ok(Self {
            id: super::work::token(),
            revision: doc["revision"].as_u64().ok_or_else(invalid)?,
            change: doc["change"].as_u64().ok_or_else(invalid)?,
            hashes,
            last_len,
            paragraphs,
            removed,
            moved,
            next: 0,
            total,
        })
    }
    fn cursor(&self) -> Option<String> {
        (self.next < self.total).then(|| format!("{}.{}", self.id, self.next))
    }
    fn page(&mut self, limit: usize) -> Value {
        let start = self.next;
        let mut skip = start;
        let mut out = Vec::new();
        let mut left = limit;
        for (number, offset, text) in &self.paragraphs {
            let size = text.chars().count();
            if skip >= size {
                skip -= size;
                continue;
            }
            let count = (size - skip).min(left);
            let part: String = text.chars().skip(skip).take(count).collect();
            out.push(json!({"ref":format!("P{number}"),"fromChar":offset+skip,"text":part}));
            self.next += count;
            left -= count;
            if left == 0 {
                break;
            }
            skip = 0;
        }
        if self.next == self.total {
            self.paragraphs.clear();
        }
        let mut result = json!({"id":self.id,"revision":self.revision,"change":self.change,"paragraphs":out,
            "charCount":self.next-start,"totalChars":self.total,"nextCursor":self.cursor()});
        if start == 0 {
            result["removedOrChanged"] = json!(self.removed);
            result["moved"] = json!(self.moved);
        }
        result
    }
}

pub fn read(
    path: &Path,
    stage: &str,
    id: Option<&str>,
    after: Option<&str>,
    cursor: Option<&str>,
    limit: usize,
    notes: Option<Value>,
) -> Result<Value> {
    let project = identity(path)?;
    let root = Paths::user()?.root.join("reading");
    checked_directory(&root)?;
    let file = root.join(format!("{project}.json"));
    if stage == "status" && !file.exists() {
        return Ok(json!({"savedId":null,"activeId":null}));
    }
    fs::create_dir_all(&root).map_err(io)?;
    let lock = super::managed_lock(&root.join(format!("{project}.lock")))?;
    let mut library: Library = match fs::symlink_metadata(&file) {
        Ok(meta) if meta.is_file() => serde_json::from_slice(&fs::read(&file).map_err(io)?)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Library::default(),
        _ => return Err(stale()),
    };
    let saved = library.saved.as_ref();
    let reply = match stage {
        "status" => {
            return Ok(
                json!({"savedId":saved.map(|s|&s.id),"notes":saved.map(|s|&s.notes),
            "activeId":library.active.as_ref().map(|a|&a.id),"nextCursor":library.active.as_ref().and_then(Edition::cursor)}),
            );
        }
        "save" if after.is_none() && cursor.is_none() => {
            let a = library.active.take().ok_or_else(stale)?;
            if id != Some(a.id.as_str()) || a.next != a.total {
                return Err(stale());
            }
            let notes = notes.filter(Value::is_object).ok_or_else(invalid)?;
            library.saved = Some(Checkpoint {
                id: a.id,
                hashes: a.hashes,
                last_len: a.last_len,
                notes,
            });
            json!({"savedId":id})
        }
        "page" if limit > 0 && id.is_none() && notes.is_none() => {
            if let Some(token) = cursor {
                if after.is_some()
                    || library.active.as_ref().and_then(Edition::cursor).as_deref() != Some(token)
                {
                    return Err(stale());
                }
            } else {
                let prior = match after {
                    Some(key) => Some(saved.filter(|s| s.id == key).ok_or_else(stale)?),
                    None => None,
                };
                let doc = Store::open(path)?
                    .manuscript()?
                    .read(None, None, None, None, None)?;
                library.active = Some(Edition::freeze(doc, prior)?);
            }
            library.active.as_mut().ok_or_else(stale)?.page(limit)
        }
        _ => return Err(invalid()),
    };
    if identity(path)? != project {
        return Err(stale());
    }
    write_file(&file, |out| out.write_all(&serde_json::to_vec(&library)?))?;
    drop(lock);
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn incremental_read_preserves_duplicates_and_omits_unchanged_text() {
        let doc = |words: &[&str]| json!({"revision":1,"change":1,"paragraphs":words.iter().map(|w|json!({"text":w})).collect::<Vec<_>>()});
        let first = Edition::freeze(doc(&["甲", "乙", "乙", "旧"]), None).unwrap();
        let saved = Checkpoint {
            id: first.id,
            hashes: first.hashes,
            last_len: first.last_len,
            notes: Value::Null,
        };
        let mut next =
            Edition::freeze(doc(&["甲", "新", "乙", "乙", "追加"]), Some(&saved)).unwrap();
        assert_eq!(next.removed, vec![4]);
        assert_eq!(next.moved, vec![(2, 3), (3, 4)]);
        assert_eq!(next.page(2)["paragraphs"][1]["text"], "追");
        assert_eq!(next.page(2)["paragraphs"][0]["text"], "加");
        assert!(next.cursor().is_none());
        let mut append =
            Edition::freeze(doc(&["甲", "乙", "乙", "旧新内容"]), Some(&saved)).unwrap();
        let page = append.page(10);
        assert_eq!(page["paragraphs"][0]["text"], "新内容");
        assert_eq!(page["paragraphs"][0]["fromChar"], 1);
    }
}
