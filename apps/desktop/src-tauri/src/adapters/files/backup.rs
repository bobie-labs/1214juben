use super::{digest, page, Error, Result, Shelf};
use crate::work::history::{History, Market, Project};
use crate::work::{SeasonDocument, SeriesDocument, Target};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Backup {
    sha256: String,
    data: Manuscripts,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manuscripts {
    format: u32,
    history: History,
    texts: Vec<String>,
}

#[derive(Serialize)]
pub struct Inventory<'a> {
    title: &'a str,
    market: Market,
    versions: usize,
    episodes: usize,
}

fn damaged() -> Error {
    Error::new("backup", "备份内容不完整或已改变")
}

impl Backup {
    pub fn inspect(&self) -> Result<Inventory<'_>> {
        let Manuscripts {
            format,
            history,
            texts,
        } = &self.data;
        if *format != 1 {
            return Err(Error::new("format", "无法识别的备份格式"));
        }
        if self.sha256 != digest(&serde_json::to_vec(&self.data)?)
            || history.records().len() != texts.len()
        {
            return Err(damaged());
        }
        history.validate(history.project.id)?;
        let mut hashes: HashMap<(Target, u64), &str> = HashMap::new();
        for (change, text) in history.records().iter().zip(texts) {
            if change.project_version.is_none()
                || text.trim().is_empty()
                || digest(text.as_bytes()) != change.sha256
            {
                return Err(damaged());
            }
            if let Some(n) = change.restored_from {
                if hashes.get(&(change.target, n)).copied() != Some(change.sha256.as_str()) {
                    return Err(damaged());
                }
            }
            hashes.insert((change.target, change.base + 1), change.sha256.as_str());
        }
        Ok(Inventory {
            title: &history.project.title,
            market: history.project.market,
            versions: texts.len(),
            episodes: history
                .latest()
                .filter(|c| matches!(c.target, Target::Episode { .. }))
                .count(),
        })
    }
}

fn embeds_identity(target: Target) -> bool {
    matches!(
        target,
        Target::Series {
            document: SeriesDocument::Map,
            ..
        } | Target::Season {
            document: SeasonDocument::Handoff,
            ..
        }
    )
}

fn rebind_identity_refs(text: &str, ids: &HashMap<String, String>) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut copied = 0;
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'"' {
            i += 1;
            continue;
        }
        let start = i + 1;
        let mut end = start;
        while end < bytes.len() {
            match bytes[end] {
                b'\\' => end += 2,
                b'"' => break,
                _ => end += 1,
            }
        }
        if end >= bytes.len() {
            break;
        }
        if let Some(new_id) = ids.get(&text[start..end]) {
            out.push_str(&text[copied..start]);
            out.push_str(new_id);
            copied = end;
        }
        i = end + 1;
    }
    out.push_str(&text[copied..]);
    out
}

impl Shelf {
    pub fn backup(&self, project: Uuid) -> Result<Backup> {
        // Read the index once. Every published version has an immutable body.
        let history = self.manifest(project)?.history.published_only();
        let dir = self.dir(project);
        let texts = history
            .records()
            .iter()
            .map(|c| Ok(page(&dir, c)?.text))
            .collect::<Result<Vec<_>>>()?;
        let data = Manuscripts {
            format: 1,
            history,
            texts,
        };
        let sha256 = digest(&serde_json::to_vec(&data)?);
        Ok(Backup { data, sha256 })
    }

    pub fn import_copy(&self, backup: Backup, title: String) -> Result<Project> {
        backup.inspect()?;
        if title.trim().is_empty() {
            return Err(Error::new("title", "请填写副本名称"));
        }
        let Manuscripts {
            history,
            mut texts,
            ..
        } = backup.data;
        let previous_project = history.project.id;
        let (mut history, renamed) = history.into_copy(title);
        let mut ids: HashMap<String, String> = renamed
            .into_iter()
            .map(|(before, after)| (before.to_string(), after.to_string()))
            .collect();
        ids.insert(previous_project.to_string(), history.project.id.to_string());
        for (change, text) in history
            .records_mut()
            .iter_mut()
            .zip(texts.iter_mut())
        {
            if !embeds_identity(change.target) {
                continue;
            }
            *text = rebind_identity_refs(text, &ids);
            change.sha256 = digest(text.as_bytes());
        }
        self.establish(history, &texts)
    }
}
