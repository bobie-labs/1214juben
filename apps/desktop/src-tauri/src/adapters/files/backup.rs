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
    records: &[crate::work::history::Change],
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
    if expected_kind == Some("author_handoff") {
        verify_author_handoff_digest(&value)?;
    }
    let original_author_operation = value
        .get("authorConfirmation")
        .and_then(Value::as_object)
        .and_then(|confirmation| confirmation.get("operation"))
        .and_then(Value::as_str)
        .map(str::to_owned);
    let strict_metadata = expected_kind.is_some();
    let mut pending_operation_map = HashMap::new();
    if strict_metadata {
        if let (Some(pending), Some(reference)) = (
            value.get("pendingProgressOperation").and_then(Value::as_str),
            value.get("pendingProgressRef").and_then(Value::as_object),
        ) {
            if !operation_map.contains_key(pending) {
                let reference_target: Target = serde_json::from_value(
                    reference.get("target").cloned().ok_or_else(damaged)?,
                ).map_err(|_| damaged())?;
                let revision_number = reference
                    .get("revision")
                    .and_then(|revision| revision.get("number"))
                    .and_then(Value::as_u64)
                    .ok_or_else(damaged)?;
                let episode_operation = records.iter().find(|change| {
                    change.project_version.is_some()
                        && change.target == reference_target
                        && change.base + 1 == revision_number
                }).map(|change| change.operation.to_string());
                if let Some(original_episode_operation) = episode_operation {
                    let copied_episode_operation = operation_map
                        .get(&original_episode_operation)
                        .ok_or_else(damaged)?;
                    let copied_target = match reference_target {
                        Target::Episode { season, episode, .. } =>
                            format!("{}:{}:{}", new_project_id(project_map)?, season, episode),
                        _ => return Err(damaged()),
                    };
                    pending_operation_map.insert(
                        pending.to_owned(),
                        session_progress_operation(copied_episode_operation, &copied_target),
                    );
                } else {
                    return Err(damaged());
                }
            }
        }
    }
    let changed = rebind_json_value(&mut value, project_map, operation_map, &pending_operation_map, identity_map, strict_metadata)?;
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

fn new_project_id(project_map: &HashMap<String, String>) -> Result<&str> {
    project_map.values().next().map(String::as_str).ok_or_else(damaged)
}

fn session_progress_operation(operation: &str, target: &str) -> String {
    let digest = sha2::Sha256::digest(format!("writing-session-progress:{operation}:{target}").as_bytes());
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Uuid::from_bytes(bytes).to_string()
}

fn validate_metadata_shape(value: &Value, expected_kind: Option<&str>) -> Result<()> {
    let schema: Value = serde_json::from_str(include_str!("../../../../agent/writing-metadata-schema.json"))
        .map_err(|_| damaged())?;
    if schema.get("version") != Some(&Value::from(1)) { return Err(damaged()); }
    let object = value.as_object().ok_or_else(damaged)?;
    let Some(kind) = object.get("kind").and_then(Value::as_str) else {
        if expected_kind.is_some() { return Err(damaged()); }
        return Ok(())
    };
    if expected_kind.is_some_and(|expected| expected != kind) { return Err(damaged()); }
    if expected_kind.is_none() && matches!(kind, "writing_session" | "author_handoff") {
        return Err(damaged());
    }
    let schema_required = |document: &str| -> Result<Vec<&str>> {
        schema.get(document)
            .and_then(|item| item.get("required"))
            .and_then(Value::as_array)
            .ok_or_else(damaged)
            .and_then(|items| items.iter().map(|item| item.as_str().ok_or_else(damaged)).collect())
    };
    let required = |keys: &[&str]| -> Result<()> {
        if object.keys().any(|key| !keys.contains(&key.as_str())) ||
            keys.iter().any(|key| !object.contains_key(*key)) { Err(damaged()) } else { Ok(()) }
    };
    let string = |key: &str| -> Result<()> {
        if object.get(key).and_then(Value::as_str).is_some() { Ok(()) } else { Err(damaged()) }
    };
    let uuid_string = |key: &str| -> Result<()> {
        let value = object.get(key).and_then(Value::as_str).ok_or_else(damaged)?;
        uuid::Uuid::parse_str(value).map(|_| ()).map_err(|_| damaged())
    };
    let safe_positive = |value: Option<&Value>| -> bool {
        value.and_then(Value::as_u64).is_some_and(|number| number > 0 && number <= 9_007_199_254_740_991)
    };
    let nullable_string = |key: &str| -> Result<()> {
        if object.get(key).is_some_and(|value| value.is_null() || value.is_string()) { Ok(()) } else { Err(damaged()) }
    };
    let reference_schema = schema.get("reference").and_then(Value::as_object).ok_or_else(damaged)?;
    let revision_shapes = schema.get("revisionShapes").and_then(Value::as_object).ok_or_else(damaged)?;
    let shape_fields = |name: &str| -> Result<Vec<&str>> {
        revision_shapes.get(name)
            .and_then(Value::as_array)
            .ok_or_else(damaged)
            .and_then(|items| items.iter().map(|item| item.as_str().ok_or_else(damaged)).collect())
    };
    let short_revision_fields = shape_fields("short")?;
    let full_revision_fields = shape_fields("full")?;
    let fields = |name: &str| -> Result<Vec<&str>> {
        reference_schema.get(name)
            .and_then(|item| item.get("required"))
            .and_then(Value::as_array)
            .ok_or_else(damaged)
            .and_then(|items| items.iter().map(|item| item.as_str().ok_or_else(damaged)).collect())
    };
    let exact_fields = |value: &Value, expected: &[&str]| -> Result<()> {
        let object = value.as_object().ok_or_else(damaged)?;
        if object.len() == expected.len() && object.keys().all(|key| expected.contains(&key.as_str())) { Ok(()) } else { Err(damaged()) }
    };
    let short_revision = |value: &Value| -> Result<()> {
        let revision = value.as_object().ok_or_else(damaged)?;
        if revision.len() == short_revision_fields.len() && revision.keys().all(|key| short_revision_fields.contains(&key.as_str())) &&
            safe_positive(revision.get("number")) { Ok(()) } else { Err(damaged()) }
    };
    let full_revision = |value: &Value| -> Result<()> {
        let revision = value.as_object().ok_or_else(damaged)?;
        if revision.len() == full_revision_fields.len() && revision.keys().all(|key| full_revision_fields.contains(&key.as_str())) &&
            revision.get("project").and_then(Value::as_str).and_then(|value| uuid::Uuid::parse_str(value).ok()).is_some() &&
            revision.get("season").and_then(Value::as_str).is_some_and(|value| !value.is_empty()) &&
            revision.get("entry").and_then(Value::as_str).is_some_and(|value| !value.is_empty()) &&
            safe_positive(revision.get("number")) { Ok(()) } else { Err(damaged()) }
    };
    let reference = |value: &Value| -> Result<()> {
        let reference = value.as_object().ok_or_else(damaged)?;
        if reference.len() != 2 || reference.keys().any(|key| !["target", "revision"].contains(&key.as_str())) ||
            !reference.contains_key("target") || !reference.contains_key("revision") { return Err(damaged()) }
        let target = reference.get("target").and_then(Value::as_object).ok_or_else(damaged)?;
        if target.get("project").and_then(Value::as_str).and_then(|value| uuid::Uuid::parse_str(value).ok()).is_none() { return Err(damaged()) }
        let revision_object = reference.get("revision").and_then(Value::as_object).ok_or_else(damaged)?;
        if target.get("document").and_then(Value::as_str) == Some("map") {
            let target_fields = fields("mapTarget")?;
            let revision_fields = fields("mapRevision")?;
            exact_fields(reference.get("target").ok_or_else(damaged)?, &target_fields)?;
            exact_fields(reference.get("revision").ok_or_else(damaged)?, &revision_fields)?;
            if target.get("entry").and_then(Value::as_str).is_none_or(|value| value.is_empty()) ||
                !safe_positive(revision_object.get("number")) { return Err(damaged()) }
        } else {
            let target_fields = fields("episodeTarget")?;
            let revision_fields = fields("episodeRevision")?;
            exact_fields(reference.get("target").ok_or_else(damaged)?, &target_fields)?;
            exact_fields(reference.get("revision").ok_or_else(damaged)?, &revision_fields)?;
            if target.get("document").is_some() || target.len() != 3 || !safe_positive(target.get("season")) ||
                !safe_positive(target.get("episode")) ||
                revision_object.get("project").and_then(Value::as_str).and_then(|value| uuid::Uuid::parse_str(value).ok()).is_none() ||
                revision_object.get("season").and_then(Value::as_str).is_none_or(|value| value.is_empty()) ||
                revision_object.get("entry").and_then(Value::as_str).is_none_or(|value| value.is_empty()) ||
                !safe_positive(revision_object.get("number")) { return Err(damaged()) }
        }
        Ok(())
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
            let keys = schema_required("writing_session")?;
            let allowed = schema
                .get("writing_session")
                .and_then(|item| item.get("allowed"))
                .and_then(Value::as_array)
                .ok_or_else(damaged)?
                .iter()
                .map(|item| item.as_str().ok_or_else(damaged))
                .collect::<Result<Vec<_>>>()?;
            if object.keys().any(|key| !allowed.contains(&key.as_str())) ||
                keys.iter().any(|key| !object.contains_key(*key)) { return Err(damaged()) }
            if object.get("format") != Some(&Value::from(1)) || object.get("kind") != Some(&Value::from(kind)) { return Err(damaged()) }
            for key in ["arcId", "createdAt"] { string(key)?; }
            for key in ["sessionId", "creationOperation"] { uuid_string(key)?; }
            for key in ["closedAt", "closeReason"] { nullable_string(key)?; }
            if !object.get("sourceSessionId").is_some_and(|value| value.is_null() || value.as_str().and_then(|value| uuid::Uuid::parse_str(value).ok()).is_some()) { return Err(damaged()) }
            for key in ["closingOperation"] { if !object.get(key).is_some_and(|value| value.is_null() || value.as_str().and_then(|value| uuid::Uuid::parse_str(value).ok()).is_some()) { return Err(damaged()) } }
            if !matches!(object.get("status").and_then(Value::as_str), Some("open") | Some("closed")) { return Err(damaged()) }
            if let Some(progress_pending) = object.get("progressPending") {
                if !progress_pending.is_boolean() { return Err(damaged()) }
                if progress_pending.as_bool() == Some(true) &&
                    (object.get("pendingProgressRef").is_none_or(Value::is_null) ||
                     object.get("pendingProgressOperation").and_then(Value::as_str).is_none()) { return Err(damaged()) }
            }
            let range = object.get("seasonRange").and_then(Value::as_object).ok_or_else(damaged)?;
            if range.len() != 2 || !safe_positive(range.get("start")) || !safe_positive(range.get("end")) { return Err(damaged()) }
            references("structureRefs")?;
            if let Some(value) = object.get("createdFormalRevision") { if !value.is_null() { short_revision(value)?; } }
            if let Some(value) = object.get("lastConfirmedRevision") { if !value.is_null() { full_revision(value)?; } }
            if let Some(value) = object.get("progressRef") { if !value.is_null() { reference(value)?; } }
            if let Some(value) = object.get("pendingProgressRef") { if !value.is_null() { reference(value)?; } }
            if let Some(value) = object.get("pendingProgressOperation") { if !value.is_null() && value.as_str().and_then(|value| uuid::Uuid::parse_str(value).ok()).is_none() { return Err(damaged()) } }
        }
        "author_handoff" => {
            let required_fields = schema_required("author_handoff")?;
            let allowed = schema
                .get("author_handoff")
                .and_then(|item| item.get("allowed"))
                .and_then(Value::as_array)
                .ok_or_else(damaged)?
                .iter()
                .map(|item| item.as_str().ok_or_else(damaged))
                .collect::<Result<Vec<_>>>()?;
            if object.keys().any(|key| !allowed.contains(&key.as_str())) ||
                required_fields.iter().any(|key| !object.contains_key(*key)) { return Err(damaged()) }
            if object.get("format") != Some(&Value::from(1)) || object.get("kind") != Some(&Value::from(kind)) { return Err(damaged()) }
            for key in ["fromArcId", "toArcId"] { string(key)?; }
            uuid_string("handoffId")?;
            if !object.get("sourceSessionId").is_some_and(|value| value.is_null() || value.as_str().and_then(|value| uuid::Uuid::parse_str(value).ok()).is_some()) { return Err(damaged()) }
            if let Some(value) = object.get("sourceHandoffId") { if !value.is_null() && value.as_str().and_then(|value| uuid::Uuid::parse_str(value).ok()).is_none() { return Err(damaged()) } }
            if !safe_positive(object.get("handoffRevision")) { return Err(damaged()) }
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
                confirmation.get("operation").and_then(Value::as_str).and_then(|value| uuid::Uuid::parse_str(value).ok()).is_none() ||
                !confirmation.get("sourceOperation").is_some_and(|value| value.is_null() || value.as_str().and_then(|value| uuid::Uuid::parse_str(value).ok()).is_some()) ||
                confirmation.get("confirmedAt").and_then(Value::as_str).is_none() ||
                confirmation.get("contentSha256").and_then(Value::as_str).is_none() { return Err(damaged()) }
            full_revision(confirmation.get("confirmedFormalRevision").ok_or_else(damaged)?)?;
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

fn verify_author_handoff_digest(value: &Value) -> Result<()> {
    let object = value.as_object().ok_or_else(damaged)?;
    let confirmation = object.get("authorConfirmation").and_then(Value::as_object).ok_or_else(damaged)?;
    let expected = confirmation.get("contentSha256").and_then(Value::as_str).ok_or_else(damaged)?;
    let mut content = serde_json::Map::new();
    for key in ["fromArcId", "toArcId", "sourceRefs", "confirmedFacts", "unresolvedItems", "downstreamConstraints", "commitments", "exclusions"] {
        content.insert(key.to_owned(), object.get(key).cloned().ok_or_else(damaged)?);
    }
    let bytes = serde_jcs::to_vec(&Value::Object(content)).map_err(|_| damaged())?;
    let actual = format!("{:x}", sha2::Sha256::digest(bytes));
    if actual == expected { Ok(()) } else { Err(damaged()) }
}

fn rebind_json_value(
    value: &mut Value,
    project_map: &HashMap<String, String>,
    operation_map: &HashMap<String, String>,
    pending_operation_map: &HashMap<String, String>,
    identity_map: &mut HashMap<String, String>,
    strict_metadata: bool,
) -> Result<bool> {
    let mut changed = false;
    match value {
        Value::Array(items) => {
            for item in items {
                changed |= rebind_json_value(item, project_map, operation_map, pending_operation_map, identity_map, strict_metadata)?;
            }
        }
        Value::Object(map) => {
            for (key, item) in map.iter_mut() {
                if strict_metadata && key == "sourceOperation" {
                    continue;
                }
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
                        "pendingProgressOperation" => {
                            if let Some(mapped) = operation_map.get(old) {
                                Some(mapped)
                            } else if let Some(mapped) = pending_operation_map.get(old) {
                                Some(mapped)
                            } else if strict_metadata {
                                Some(&*identity_map.entry(old.to_owned())
                                    .or_insert_with(|| uuid::Uuid::new_v4().to_string()))
                            } else {
                                None
                            }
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
                        changed |= rebind_json_value(item, project_map, operation_map, pending_operation_map, identity_map, strict_metadata)?;
                    }
                } else {
                    changed |= rebind_json_value(item, project_map, operation_map, pending_operation_map, identity_map, strict_metadata)?;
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
        let records = history.records().to_vec();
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
            if let Some(next) = rebind_json_text(text, change.target, &project_map, &operation_map, &records, &mut identity_map)? {
                if next != *text {
                    change.sha256 = digest(next.as_bytes());
                    *text = next;
                }
            }
        }
        self.establish(history, &texts)
    }
}
