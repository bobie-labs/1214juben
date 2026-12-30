use super::{digest, page, Error, Result, Shelf};
use crate::work::history::{History, Market, Project};
use crate::work::{SeasonDocument, SeriesDocument, Target};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::Digest as Sha256Digest;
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
        if !matches!(*format, 1 | 2) {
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
            if *format == 1 && is_new_metadata(change.target) {
                return Err(Error::new("format", "旧备份包含新元数据，不能静默迁移"));
            }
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
            document: SeasonDocument::Handoff
                | SeasonDocument::WritingSession
                | SeasonDocument::AuthorHandoff,
            ..
        }
    )
}

fn is_new_metadata(target: Target) -> bool {
    matches!(
        target,
        Target::Season {
            document: SeasonDocument::WritingSession | SeasonDocument::AuthorHandoff,
            ..
        }
    )
}

fn rebind_json_text(
    text: &str,
    target: Target,
    project_map: &HashMap<String, String>,
    operation_map: &HashMap<String, String>,
    identity_map: &mut HashMap<String, String>,
) -> Result<Option<String>> {
    let mut value: Value = serde_json::from_str(text).map_err(|_| damaged())?;
    if !value.is_object() {
        return Err(damaged());
    }
    let expected_kind = match target {
        Target::Season { document: SeasonDocument::WritingSession, .. } => Some("writing_session"),
        Target::Season { document: SeasonDocument::AuthorHandoff, .. } => Some("author_handoff"),
        _ => None,
    };
    validate_metadata_shape(&value, expected_kind)?;
    let original_author_operation = value
        .get("authorConfirmation")
        .and_then(Value::as_object)
        .and_then(|confirmation| confirmation.get("operation"))
        .and_then(Value::as_str)
        .map(str::to_owned);
    let strict_metadata = expected_kind.is_some();
    let changed = rebind_json_value(&mut value, project_map, operation_map, identity_map, strict_metadata)?;
    if changed {
        if value.get("kind").and_then(Value::as_str) == Some("author_handoff") {
            let original_operation = original_author_operation.ok_or_else(damaged)?;
            let confirmation = value
                .get_mut("authorConfirmation")
                .and_then(Value::as_object_mut)
                .ok_or_else(damaged)?;
            if operation_map.get(&original_operation).is_none() {
                return Err(damaged());
            }
            confirmation.insert("sourceOperation".to_owned(), Value::String(original_operation));
        }
        refresh_author_handoff_digest(&mut value)?;
        Ok(Some(serde_json::to_string(&value).map_err(|_| damaged())?))
    } else {
        Ok(None)
    }
}

fn validate_metadata_shape(value: &Value, expected_kind: Option<&str>) -> Result<()> {
    let object = value.as_object().ok_or_else(damaged)?;
    let Some(kind) = object.get("kind").and_then(Value::as_str) else {
        if expected_kind.is_some() { return Err(damaged()); }
        return Ok(())
    };
    if expected_kind.is_some_and(|expected| expected != kind) { return Err(damaged()); }
    let required = |keys: &[&str]| -> Result<()> {
        if object.keys().any(|key| !keys.contains(&key.as_str())) ||
            keys.iter().any(|key| !object.contains_key(*key)) { Err(damaged()) } else { Ok(()) }
    };
    let string = |key: &str| -> Result<()> {
        if object.get(key).and_then(Value::as_str).is_some() { Ok(()) } else { Err(damaged()) }
    };
    let nullable_string = |key: &str| -> Result<()> {
        if object.get(key).is_some_and(|value| value.is_null() || value.is_string()) { Ok(()) } else { Err(damaged()) }
    };
    let revision = |value: &Value| -> Result<()> {
        let revision = value.as_object().ok_or_else(damaged)?;
        if revision.len() == 1 && revision.get("number").and_then(Value::as_u64).is_some() ||
            revision.len() == 4 &&
                revision.get("project").and_then(Value::as_str).is_some() &&
                revision.get("season").and_then(Value::as_str).is_some() &&
                revision.get("entry").and_then(Value::as_str).is_some() &&
                revision.get("number").and_then(Value::as_u64).is_some() { Ok(()) } else { Err(damaged()) }
    };
    let reference = |value: &Value| -> Result<()> {
        let reference = value.as_object().ok_or_else(damaged)?;
        if reference.keys().any(|key| !["target", "revision", "entry"].contains(&key.as_str())) ||
            !reference.contains_key("target") || !reference.contains_key("revision") { return Err(damaged()) }
        let target = reference.get("target").and_then(Value::as_object).ok_or_else(damaged)?;
        if target.keys().any(|key| !["project", "season", "episode", "document", "entry"].contains(&key.as_str())) ||
            target.get("project").and_then(Value::as_str).is_none() { return Err(damaged()) }
        if let Some(entry) = reference.get("entry") {
            let entry = entry.as_object().ok_or_else(damaged)?;
            let keys = ["id", "project", "layer", "kind", "body", "parent", "range", "position",
                "status", "source", "revision", "dependencies"];
            if entry.keys().any(|key| !keys.contains(&key.as_str())) ||
                ["id", "project", "layer", "kind", "body", "parent", "position", "status", "source", "revision", "dependencies"]
                    .iter().any(|key| !entry.contains_key(*key)) ||
                entry.get("id").and_then(Value::as_str).is_none() ||
                entry.get("project").and_then(Value::as_str).is_none() ||
                entry.get("layer").and_then(Value::as_str).is_none() ||
                entry.get("kind").and_then(Value::as_str).is_none() ||
                entry.get("body").and_then(Value::as_str).is_none() ||
                entry.get("status").and_then(Value::as_str).is_none() ||
                entry.get("revision").and_then(Value::as_u64).is_none() ||
                !entry.get("dependencies").is_some_and(Value::is_array) ||
                entry.get("parent").is_some_and(|value| !value.is_null() && !value.is_string()) ||
                entry.get("position").is_some_and(|value| !value.is_null() && !value.is_object()) ||
                entry.get("range").is_some_and(|value| !value.is_null() && !value.is_object()) ||
                entry.get("source").and_then(Value::as_object).is_none() { return Err(damaged()) }
        }
        let revision_value = reference.get("revision").ok_or_else(damaged)?;
        let revision_object = revision_value.as_object().ok_or_else(damaged)?;
        if revision_object.len() == 1 && revision_object.get("number").and_then(Value::as_u64).is_some() {
            return Ok(())
        }
        if revision_object.len() == 4 &&
            revision_object.get("project").and_then(Value::as_str).is_some() &&
            revision_object.get("season").and_then(Value::as_str).is_some() &&
            revision_object.get("entry").and_then(Value::as_str).is_some() &&
            revision_object.get("number").and_then(Value::as_u64).is_some() { return Ok(()) }
        Err(damaged())
    };
    let references = |key: &str| -> Result<()> {
        let values = object.get(key).and_then(Value::as_array).ok_or_else(damaged)?;
        for value in values { reference(value)?; }
        Ok(())
    };
    let strings = |key: &str| -> Result<()> {
        let values = object.get(key).and_then(Value::as_array).ok_or_else(damaged)?;
        if values.iter().all(Value::is_string) { Ok(()) } else { Err(damaged()) }
    };
    match kind {
        "writing_session" => {
            required(&["format", "kind", "sessionId", "sourceSessionId", "arcId", "seasonRange",
                "structureRefs", "progressRef", "createdFormalRevision", "createdAt", "creationOperation",
                "status", "closedAt", "closeReason", "closingOperation", "lastConfirmedRevision"])?;
            if object.get("format") != Some(&Value::from(1)) || object.get("kind") != Some(&Value::from(kind)) { return Err(damaged()) }
            for key in ["sessionId", "arcId", "createdAt", "creationOperation"] { string(key)?; }
            for key in ["sourceSessionId", "closedAt", "closeReason", "closingOperation"] { nullable_string(key)?; }
            if !matches!(object.get("status").and_then(Value::as_str), Some("open") | Some("closed")) { return Err(damaged()) }
            let range = object.get("seasonRange").and_then(Value::as_object).ok_or_else(damaged)?;
            if range.len() != 2 || range.get("start").and_then(Value::as_u64).is_none() || range.get("end").and_then(Value::as_u64).is_none() { return Err(damaged()) }
            references("structureRefs")?;
            for key in ["createdFormalRevision", "lastConfirmedRevision"] {
                if let Some(value) = object.get(key) { if !value.is_null() { revision(value)?; } }
            }
            if let Some(value) = object.get("progressRef") { if !value.is_null() { reference(value)?; } }
        }
        "author_handoff" => {
            let allowed = ["format", "kind", "handoffId", "handoffRevision", "fromArcId", "toArcId",
                "sourceSessionId", "sourceHandoffId", "sourceRefs", "authorConfirmation", "confirmedFacts",
                "unresolvedItems", "downstreamConstraints", "commitments", "exclusions"];
            let required_fields = ["format", "kind", "handoffId", "handoffRevision", "fromArcId", "toArcId",
                "sourceSessionId", "sourceRefs", "authorConfirmation", "confirmedFacts", "unresolvedItems",
                "downstreamConstraints", "commitments", "exclusions"];
            if object.keys().any(|key| !allowed.contains(&key.as_str())) ||
                required_fields.iter().any(|key| !object.contains_key(*key)) { return Err(damaged()) }
            if object.get("format") != Some(&Value::from(1)) || object.get("kind") != Some(&Value::from(kind)) { return Err(damaged()) }
            for key in ["handoffId", "fromArcId", "toArcId"] { string(key)?; }
            nullable_string("sourceSessionId")?;
            if let Some(value) = object.get("sourceHandoffId") { if !value.is_null() && !value.is_string() { return Err(damaged()) } }
            if object.get("handoffRevision").and_then(Value::as_u64).is_none() { return Err(damaged()) }
            references("sourceRefs")?;
            for key in ["confirmedFacts", "unresolvedItems", "downstreamConstraints", "commitments"] { strings(key)?; }
            let exclusions = object.get("exclusions").and_then(Value::as_array).ok_or_else(damaged)?;
            for exclusion in exclusions {
                let item = exclusion.as_object().ok_or_else(damaged)?;
                if item.len() != 2 || item.keys().any(|key| !["candidateId", "reason"].contains(&key.as_str())) ||
                    item.get("candidateId").and_then(Value::as_str).is_none() || item.get("reason").and_then(Value::as_str).is_none() { return Err(damaged()) }
            }
            let confirmation = object.get("authorConfirmation").and_then(Value::as_object).ok_or_else(damaged)?;
            if confirmation.len() != 5 || confirmation.keys().any(|key| !["operation", "sourceOperation", "confirmedAt", "confirmedFormalRevision", "contentSha256"].contains(&key.as_str())) ||
                confirmation.get("operation").and_then(Value::as_str).is_none() ||
                !confirmation.get("sourceOperation").is_some_and(|value| value.is_null() || value.is_string()) ||
                confirmation.get("confirmedAt").and_then(Value::as_str).is_none() ||
                confirmation.get("contentSha256").and_then(Value::as_str).is_none() { return Err(damaged()) }
            revision(confirmation.get("confirmedFormalRevision").ok_or_else(damaged)?)?;
        }
        _ => {}
    }
    Ok(())
}

fn refresh_author_handoff_digest(value: &mut Value) -> Result<()> {
    let Some(object) = value.as_object() else { return Ok(()) };
    if !object.get("kind").and_then(Value::as_str).is_some_and(|kind| kind == "author_handoff") {
        return Ok(())
    }
    if !object.get("authorConfirmation").and_then(Value::as_object).is_some() {
        return Ok(())
    }
    let mut content = serde_json::Map::new();
    for key in [
        "fromArcId",
        "toArcId",
        "sourceRefs",
        "confirmedFacts",
        "unresolvedItems",
        "downstreamConstraints",
        "commitments",
        "exclusions",
    ] {
        content.insert(key.to_owned(), object.get(key).cloned().ok_or_else(damaged)?);
    }
    let bytes = serde_jcs::to_vec(&Value::Object(content)).map_err(|_| damaged())?;
    let confirmation = value
        .as_object_mut()
        .and_then(|object| object.get_mut("authorConfirmation"))
        .and_then(Value::as_object_mut)
        .ok_or_else(damaged)?;
    confirmation.insert(
        "contentSha256".to_owned(),
        Value::String(format!("{:x}", sha2::Sha256::digest(bytes))),
    );
    Ok(())
}

fn rebind_json_value(
    value: &mut Value,
    project_map: &HashMap<String, String>,
    operation_map: &HashMap<String, String>,
    identity_map: &mut HashMap<String, String>,
    strict_metadata: bool,
) -> Result<bool> {
    let mut changed = false;
    match value {
        Value::Array(items) => {
            for item in items {
                changed |= rebind_json_value(item, project_map, operation_map, identity_map, strict_metadata)?;
            }
        }
        Value::Object(map) => {
            for (key, item) in map.iter_mut() {
                if let Some(old) = item.as_str() {
                    let mapped = match key.as_str() {
                        "project" => {
                            if strict_metadata { Some(project_map.get(old).ok_or_else(damaged)?) }
                            else { project_map.get(old) }
                        }
                        "receiptOperation" | "operation" | "creationOperation" | "closingOperation" => {
                            if strict_metadata { Some(operation_map.get(old).ok_or_else(damaged)?) }
                            else { operation_map.get(old) }
                        }
                        "sessionId" | "sourceSessionId" | "handoffId" | "sourceHandoffId" => {
                            if uuid::Uuid::parse_str(old).is_ok() {
                                Some(&*identity_map.entry(old.to_owned()).or_insert_with(|| uuid::Uuid::new_v4().to_string()))
                            } else if strict_metadata {
                                return Err(damaged());
                            } else { None }
                        }
                        _ => None,
                    };
                    if let Some(next) = mapped {
                        *item = Value::String(next.clone());
                        changed = true;
                    } else {
                        changed |= rebind_json_value(item, project_map, operation_map, identity_map, strict_metadata)?;
                    }
                } else {
                    changed |= rebind_json_value(item, project_map, operation_map, identity_map, strict_metadata)?;
                }
            }
        }
        _ => {}
    }
    Ok(changed)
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
            format: 2,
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
        let mut identity_map = HashMap::new();
        for (change, text) in history
            .records_mut()
            .iter_mut()
            .zip(texts.iter_mut())
        {
            if !embeds_identity(change.target) {
                continue;
            }
            if let Some(next) = rebind_json_text(text, change.target, &project_map, &operation_map, &mut identity_map)? {
                if next != *text {
                    change.sha256 = digest(next.as_bytes());
                    *text = next;
                }
            }
        }
        self.establish(history, &texts)
    }
}
