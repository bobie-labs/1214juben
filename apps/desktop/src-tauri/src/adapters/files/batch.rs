use super::{digest, disk, page, Dependency, Error, Result, Shelf};
use crate::work::history::Change;
use crate::work::{Conflict, Draft, Revision, Target};
use serde::Deserialize;
use std::collections::HashSet;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Replacement {
    Text(String),
    Restore(u64),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Edit {
    target: Target,
    operation: Uuid,
    base: Revision,
    replacement: Replacement,
}

impl Shelf {
    // One manifest switch for the entire selection. The UI can never see half a rewrite.
    pub fn revise(
        &self,
        project: Uuid,
        edits: Vec<Edit>,
        dependencies: &[Dependency],
        basis: Option<Uuid>,
    ) -> Result<Vec<Change>> {
        let first = edits
            .first()
            .ok_or_else(|| Error::new("empty", "没有改动"))?;
        let id = first.operation;
        let dir = self.dir(project);
        disk::folder(&dir)?;
        let _guard = disk::lock(&dir)?;
        let mut book = self.manifest(project)?;
        let replay = book.history.by_operation(id).is_some();
        if !replay {
            // An author-approved, whole-work proposal is bound to the last published
            // manuscript, including a page added while a preview was open.
            if let Some(expected) = basis {
                let latest = book.history.latest().find(|c| c.target.is_manuscript());
                if latest.map(|c| c.operation) != Some(expected) {
                    return Err(Error::new("stale_inputs", "作品已有更新，整组未覆盖"));
                }
            }
            book.check_inputs(&dir, dependencies)?;
        }
        let mut seen = HashSet::new();
        let mut operations = HashSet::new();
        let mut changes = Vec::with_capacity(edits.len());
        for edit in edits {
            let Edit {
                target,
                operation,
                base,
                replacement,
            } = edit;
            if !target.is_manuscript()
                || (basis.is_none() && !matches!(target, Target::Episode { .. }))
                || target.project() != project
                || base.number == 0
                || !seen.insert(target)
            {
                return Err(Conflict::DifferentEntry.into());
            }
            if !operations.insert(operation)
                || book.history.by_operation(operation).is_some() != replay
            {
                return Err(Conflict::OperationReused.into());
            }
            let (text, from) = match replacement {
                Replacement::Text(text) => (text, None),
                Replacement::Restore(n) => {
                    let old = book.source(&dir, target, n)?;
                    (old.text, Some(n))
                }
            };
            if text.trim().is_empty() {
                return Err(Error::new("empty", "没有用空白覆盖正文"));
            }
            let sha = digest(text.as_bytes());
            let draft = Draft { base, text };
            let references = book
                .history
                .published(target)
                .next_back()
                .map(|change| change.references.clone())
                .unwrap_or_default();
            let record = book
                .history
                .prepare(target, operation, &draft, from, sha, references)?;
            if record.project_version.is_none() {
                return Err(Error::new("stale_inputs", "其中一页已有改动，整组均未覆盖"));
            }
            if !replay {
                let current = book
                    .history
                    .published(target)
                    .next_back()
                    .ok_or(Conflict::DifferentEntry)?;
                if page(&dir, current)?.text == draft.text {
                    return Err(Error::new("unchanged", "没有变动的页不应重复存版"));
                }
                book.history.append(record.clone());
            }
            changes.push((record, draft.text));
        }
        if !replay {
            for (record, text) in &changes {
                disk::preserve(&dir, record.operation, text.as_bytes())?;
            }
            disk::publish(&dir, &serde_json::to_vec(&book)?)
                .map_err(|e| Error::uncertain(id, e))?;
        }
        let verified = self
            .manifest(project)
            .map_err(|e| Error::uncertain(id, e.message))?;
        let mut receipts = Vec::with_capacity(changes.len());
        for (record, text) in changes {
            if verified.history.by_operation(record.operation) != Some(&record)
                || page(&dir, &record)
                    .map_err(|e| Error::uncertain(id, e.message))?
                    .text
                    != text
            {
                return Err(Error::uncertain(id, "改稿与回读不符"));
            }
            receipts.push(record);
        }
        Ok(receipts)
    }
}
