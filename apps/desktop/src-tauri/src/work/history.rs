use super::{Conflict, Draft, Reference, Revision, SeasonDocument, SeriesDocument, Target};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub enum Market {
    CN,
    NA,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Project {
    pub id: Uuid,
    pub title: String,
    pub market: Market,
}

// A candidate has no project version. It can be retrieved by operation ID,
// but cannot become the source for the next episode or for a restore.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Change {
    pub operation: Uuid,
    pub target: Target,
    pub base: u64,
    pub restored_from: Option<u64>,
    pub sha256: String,
    pub project_version: Option<u64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub references: Vec<Reference>,
}

impl Change {
    pub fn revision(&self) -> Option<Revision> {
        self.project_version.map(|_| self.target.at(self.base + 1))
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct History {
    pub project: Project,
    changes: Vec<Change>,
}

fn references_belong_to(references: &[Reference], project: Uuid) -> bool {
    references
        .iter()
        .all(|reference| reference.target.project == project)
}

impl History {
    pub fn new(project: Project) -> Self {
        Self {
            project,
            changes: vec![],
        }
    }

    pub fn validate(&self, expected: Uuid) -> Result<(), Conflict> {
        if self.project.id != expected || self.project.title.trim().is_empty() {
            return Err(Conflict::InvalidHistory);
        }
        let mut operations = HashSet::new();
        let mut revisions = HashMap::new();
        let mut version = 0;
        for change in &self.changes {
            if change.target.project() != expected
                || !operations.insert(change.operation)
                || !references_belong_to(&change.references, expected)
                || change.sha256.len() != 64
                || !change.sha256.bytes().all(|b| b.is_ascii_hexdigit())
            {
                return Err(Conflict::InvalidHistory);
            }
            let current = revisions.entry(change.target).or_insert(0);
            if let Some(from) = change.restored_from {
                if from == 0 || from > *current {
                    return Err(Conflict::InvalidHistory);
                }
            }
            if let Some(saved) = change.project_version {
                version += 1;
                if saved != version || change.base != *current {
                    return Err(Conflict::InvalidHistory);
                }
                *current += 1;
            }
        }
        Ok(())
    }

    pub fn by_operation(&self, id: Uuid) -> Option<&Change> {
        self.changes.iter().find(|change| change.operation == id)
    }

    pub fn published(&self, target: Target) -> impl DoubleEndedIterator<Item = &Change> {
        self.changes
            .iter()
            .filter(move |c| c.target == target && c.project_version.is_some())
    }

    pub fn latest(&self) -> impl Iterator<Item = &Change> {
        let mut seen = HashSet::new();
        self.changes
            .iter()
            .rev()
            .filter(move |c| c.project_version.is_some() && seen.insert(c.target))
    }

    pub fn recent_entries(&self) -> Vec<Target> {
        self.latest()
            .map(|c| c.target)
            .filter(|target| {
                !matches!(
                    target,
                    Target::Season {
                        document: SeasonDocument::Handoff,
                        ..
                    } | Target::Season {
                        document: SeasonDocument::WritingSession | SeasonDocument::AuthorHandoff,
                        ..
                    } | Target::Series {
                        document: SeriesDocument::Facts,
                        ..
                    }
                )
            })
            .collect()
    }

    pub fn prepare(
        &self,
        target: Target,
        operation: Uuid,
        draft: &Draft,
        restored_from: Option<u64>,
        sha256: String,
        references: Vec<Reference>,
    ) -> Result<Change, Conflict> {
        let current = self
            .published(target)
            .next_back()
            .and_then(Change::revision)
            .unwrap_or_else(|| target.at(0));
        if self.project.id != target.project()
            || !references_belong_to(&references, self.project.id)
            || !current.same_entry(&draft.base)
        {
            return Err(Conflict::DifferentEntry);
        }
        let mut change = Change {
            operation,
            target,
            base: draft.base.number,
            restored_from,
            sha256,
            project_version: None,
            references,
        };
        if let Some(previous) = self.by_operation(operation) {
            change.project_version = previous.project_version;
            return if previous == &change {
                Ok(change)
            } else {
                Err(Conflict::OperationReused)
            };
        }
        match current.prepare(draft) {
            Ok(_) => {
                let last = self
                    .changes
                    .iter()
                    .rev()
                    .find_map(|c| c.project_version)
                    .unwrap_or(0);
                change.project_version =
                    Some(last.checked_add(1).ok_or(Conflict::RevisionExhausted)?);
            }
            // The caller persists this entry as a retrievable, unpublished candidate.
            Err(Conflict::Edited) => return Ok(change),
            Err(other) => return Err(other),
        }
        Ok(change)
    }

    pub(crate) fn published_only(mut self) -> Self {
        self.changes.retain(|c| c.project_version.is_some());
        self
    }

    pub(crate) fn records(&self) -> &[Change] {
        &self.changes
    }

    pub(crate) fn records_mut(&mut self) -> &mut [Change] {
        &mut self.changes
    }

    // The copy must not share an identity or operation IDs with the original journal.
    pub(crate) fn into_copy(mut self, title: String) -> (Self, Vec<(Uuid, Uuid)>, Uuid) {
        let new_project_id = Uuid::new_v4();
        self.project.id = new_project_id;
        self.project.title = title;
        let mut renamed = Vec::with_capacity(self.changes.len());
        for change in &mut self.changes {
            let before = change.operation;
            change.operation = Uuid::new_v4();
            renamed.push((before, change.operation));
            match &mut change.target {
                Target::Episode { project, .. }
                | Target::Season { project, .. }
                | Target::Series { project, .. } => *project = self.project.id,
            }
            for reference in &mut change.references {
                reference.target.project = self.project.id;
                if let Some(object) = reference.revision.as_object_mut() {
                    if object.contains_key("project") {
                        object.insert(
                            "project".into(),
                            serde_json::Value::String(self.project.id.to_string()),
                        );
                    }
                }
            }
        }
        (self, renamed, new_project_id)
    }

    pub(crate) fn append(&mut self, change: Change) {
        self.changes.push(change);
    }
}
