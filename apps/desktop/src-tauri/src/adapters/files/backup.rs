use super::{digest, page, Error, Result, Shelf};
use crate::work::history::{History, Market, Project};
use crate::work::{SeasonDocument, SeriesDocument, Target};
use serde::{Deserialize, Serialize};
use serde_json::Value;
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

fn rebind_json_text(
    text: &str,
    project_map: &HashMap<String, String>,
    operation_map: &HashMap<String, String>,
) -> Result<Option<String>> {
    let mut value: Value = serde_json::from_str(text).map_err(|_| damaged())?;
    if !value.is_object() {
        return Err(damaged());
    }
    if rebind_json_value(&mut value, project_map, operation_map) {
        Ok(Some(serde_json::to_string(&value).map_err(|_| damaged())?))
    } else {
        Ok(None)
    }
}

fn rebind_json_value(
    value: &mut Value,
    project_map: &HashMap<String, String>,
    operation_map: &HashMap<String, String>,
) -> bool {
    let mut changed = false;
    match value {
        Value::Array(items) => {
            for item in items {
                changed |= rebind_json_value(item, project_map, operation_map);
            }
        }
        Value::Object(map) => {
            for (key, item) in map.iter_mut() {
                if let Some(old) = item.as_str() {
                    let mapped = match key.as_str() {
                        "project" => project_map.get(old),
                        "receiptOperation" | "operation" => operation_map.get(old),
                        _ => None,
                    };
                    if let Some(next) = mapped {
                        *item = Value::String(next.clone());
                        changed = true;
                    } else {
                        changed |= rebind_json_value(item, project_map, operation_map);
                    }
                } else {
                    changed |= rebind_json_value(item, project_map, operation_map);
                }
            }
        }
        _ => {}
    }
    changed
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
        let old_project_id = previous_project.to_string();
        let (mut history, renamed, new_project_id) = history.into_copy(title);
        let mut project_map = HashMap::new();
        project_map.insert(old_project_id, new_project_id.to_string());
        let mut operation_map = HashMap::new();
        for (before, after) in renamed {
            operation_map.insert(before.to_string(), after.to_string());
        }
        for (change, text) in history
            .records_mut()
            .iter_mut()
            .zip(texts.iter_mut())
        {
            if !embeds_identity(change.target) {
                continue;
            }
            if let Some(next) = rebind_json_text(text, &project_map, &operation_map)? {
                if next != *text {
                    change.sha256 = digest(next.as_bytes());
                    *text = next;
                }
            }
        }
        self.establish(history, &texts)
    }
}
