mod backup;
mod batch;
mod disk;
mod drafts;
pub use backup::Backup;
pub use batch::Edit;
pub use drafts::{EpisodeDraft, ExactEpisode};

use crate::work::history::{Change, History, Market, Project};
use crate::work::{Conflict, Draft, Reference, Revision, Target};
use serde::{Deserialize, Serialize, Serializer};
use sha2::{Digest, Sha256};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Dependency {
    target: Target,
    revision: Revision,
    #[serde(default)]
    season_end: bool,
}

#[derive(Debug, Serialize)]
pub struct Error {
    pub code: &'static str,
    pub message: String,
}

impl Error {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    fn uncertain(id: Uuid, reason: impl std::fmt::Display) -> Self {
        Self::new(
            "verify",
            format!("保存结果待核对，请查询操作 {id}。{reason}"),
        )
    }
}

impl From<io::Error> for Error {
    fn from(e: io::Error) -> Self {
        Self::new("storage", e.to_string())
    }
}

impl From<serde_json::Error> for Error {
    fn from(e: serde_json::Error) -> Self {
        Self::new("format", e.to_string())
    }
}

impl From<Conflict> for Error {
    fn from(c: Conflict) -> Self {
        match c {
            Conflict::Edited => Self::new(
                "edited",
                "原稿已经更新。本次文字另存为候选，请对照最新版本。",
            ),
            Conflict::DifferentEntry => Self::new("different_entry", "作品、季或集不匹配"),
            Conflict::OperationReused => Self::new("operation_conflict", "同一操作号对应不同写入"),
            Conflict::RevisionExhausted => Self::new("exhausted", "版本号已达上限"),
            Conflict::InvalidHistory => Self::new("history", "作品版本记录不完整或身份不匹配"),
        }
    }
}

type Result<T> = std::result::Result<T, Error>;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    format: u32,
    history: History,
}

impl Manifest {
    fn source(&self, dir: &Path, target: Target, from: u64) -> Result<Page> {
        let source = self
            .history
            .published(target)
            .find(|c| c.base + 1 == from)
            .ok_or_else(|| Error::new("unknown", "没有找到本集的这个历史版本"))?;
        page(dir, source)
    }

    fn check_inputs(&self, dir: &Path, dependencies: &[Dependency]) -> Result<()> {
        for dep in dependencies {
            if dep.target.project() != self.history.project.id {
                return Err(Conflict::DifferentEntry.into());
            }
            if dep.season_end {
                let Target::Episode {
                    season, episode, ..
                } = dep.target
                else {
                    return Err(Conflict::DifferentEntry.into());
                };
                let end = self
                    .history
                    .latest()
                    .filter_map(|c| match c.target {
                        Target::Episode {
                            season: s,
                            episode: n,
                            ..
                        } if s == season => Some(n),
                        _ => None,
                    })
                    .max();
                let expected = (dep.revision.number != 0).then_some(episode);
                if end != expected {
                    return Err(Error::new("stale_inputs", "前季结尾已有更新，保留候选。"));
                }
            }
            let current = match self.history.published(dep.target).next_back() {
                Some(change) => page(dir, change)?.revision,
                None => dep.target.at(0),
            };
            if current != dep.revision {
                return Err(Error::new("stale_inputs", "创作依据已有更新，保留候选。"));
            }
        }
        Ok(())
    }

    fn load(dir: &Path, project: Uuid) -> Result<Self> {
        disk::folder(dir)?;
        let data: Manifest = serde_json::from_slice(&disk::read(&dir.join("project.json"))?)?;
        if data.format != 1 {
            return Err(Error::new("format", "无法识别的作品格式，已停止写入"));
        }
        data.history.validate(project)?;
        Ok(data)
    }
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

#[derive(Serialize, Debug)]
pub struct Page {
    pub status: &'static str,
    pub revision: Revision,
    pub text: String,
    #[serde(serialize_with = "serialize_page_receipt")]
    pub receipt: Option<Change>,
}

fn serialize_page_receipt<S: Serializer>(
    receipt: &Option<Change>,
    serializer: S,
) -> std::result::Result<S::Ok, S::Error> {
    match receipt {
        Some(change) if change.references.is_empty() => {
            let mut value = serde_json::to_value(change).map_err(serde::ser::Error::custom)?;
            value["references"] = serde_json::json!([]);
            value.serialize(serializer)
        }
        _ => receipt.serialize(serializer),
    }
}

fn page(dir: &Path, change: &Change) -> Result<Page> {
    let bytes = disk::read_body(dir, change.operation)?;
    if digest(&bytes) != change.sha256 {
        return Err(Error::new(
            "integrity",
            "正文与保存时的摘要不符，已保留原文件",
        ));
    }
    let text = String::from_utf8(bytes).map_err(|e| Error::new("format", e.to_string()))?;
    let version = change.revision();
    Ok(Page {
        status: if version.is_some() {
            "saved"
        } else {
            "candidate"
        },
        revision: version.unwrap_or_else(|| change.target.at(change.base)),
        text,
        receipt: Some(change.clone()),
    })
}

#[derive(Serialize, Debug)]
pub struct EpisodeBasis {
    pub occupied: bool,
    pub revision: Revision,
    pub operation: Option<Uuid>,
}

#[derive(Serialize, Debug)]
pub struct LegacySnapshot {
    pub source: Page,
    pub episode: EpisodeBasis,
}

#[derive(Serialize, Debug)]
pub struct Book {
    pub project: BookProject,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entries: Option<Vec<Target>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub damaged: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<&'static str>,
}

#[derive(Serialize, Debug)]
pub struct BookProject {
    pub id: Uuid,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub market: Option<Market>,
}

pub struct Shelf {
    root: PathBuf,
}

impl Shelf {
    pub fn open(root: &Path) -> Result<Self> {
        disk::folder(root)?;
        Ok(Self {
            root: root.canonicalize()?,
        })
    }

    pub fn create(&self, title: String, market: Market) -> Result<Project> {
        if title.trim().is_empty() {
            return Err(Error::new("title", "请填写作品名称"));
        }
        let project = Project {
            id: Uuid::new_v4(),
            title,
            market,
        };
        self.establish(History::new(project), &[])
    }

    // One atomic manifest switch and readback shared by create, draft import and backup restore.
    fn establish(&self, history: History, texts: &[String]) -> Result<Project> {
        let id = history.project.id;
        history.validate(id)?;
        if history.records().len() != texts.len() {
            return Err(Conflict::InvalidHistory.into());
        }
        let manifest = Manifest {
            format: 1,
            history,
        };
        let bodies = manifest
            .history
            .records()
            .iter()
            .zip(texts)
            .map(|(change, text)| (change.operation, text.as_bytes()));
        disk::initialize(&self.root, id, &serde_json::to_vec(&manifest)?, bodies)?;
        let checked = (|| -> Result<Manifest> {
            let actual = self.manifest(id)?;
            if actual.history.records() != manifest.history.records()
                || actual.history.records().len() != texts.len()
            {
                return Err(Error::new("verify", "建立作品后目录有变更，请回首页核对。"));
            }
            for (change, text) in actual.history.records().iter().zip(texts) {
                if page(&self.dir(id), change)?.text != text.as_str() {
                    return Err(Error::new("verify", "建立作品后读回正文不一致，请回首页核对。"));
                }
            }
            Ok(actual)
        })();
        checked.map(|actual| actual.history.project).map_err(|_| {
            Error::new(
                "verify",
                "新作品可能已创建，尚不能确认。请先回首页核对是否已出现，不要重复提交。",
            )
        })
    }

    fn dir(&self, id: Uuid) -> PathBuf {
        self.root.join(id.to_string())
    }

    fn manifest(&self, id: Uuid) -> Result<Manifest> {
        Manifest::load(&self.dir(id), id)
    }

    pub fn list(&self) -> Result<Vec<Project>> {
        let mut projects: Vec<_> = self
            .catalog()?
            .into_iter()
            .filter_map(|b| {
                let title = b.project.title?;
                let market = b.project.market?;
                Some(Project {
                    id: b.project.id,
                    title,
                    market,
                })
            })
            .collect();
        projects.sort_by(|a, b| a.title.cmp(&b.title).then(a.id.cmp(&b.id)));
        Ok(projects)
    }

    pub fn catalog(&self) -> Result<Vec<Book>> {
        let mut good = Vec::new();
        let mut bad = Vec::new();
        for entry in fs::read_dir(&self.root)? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            if let Ok(id) = Uuid::parse_str(name) {
                if name == id.to_string() {
                    let attempt = (|| -> Result<Book> {
                        let history = self.manifest(id)?.history;
                        let modified =
                            fs::metadata(self.dir(id).join("project.json"))?.modified()?;
                        let updated_ms = modified
                            .duration_since(std::time::UNIX_EPOCH)
                            .map_err(|e| Error::new("clock", e.to_string()))?
                            .as_millis() as u64;
                        Ok(Book {
                            entries: Some(history.recent_entries()),
                            project: BookProject {
                                id: history.project.id,
                                title: Some(history.project.title),
                                market: Some(history.project.market),
                            },
                            updated_ms: Some(updated_ms),
                            damaged: None,
                            code: None,
                        })
                    })();
                    match attempt {
                        Ok(book) => good.push(book),
                        Err(error) => bad.push(Book {
                            entries: None,
                            project: BookProject {
                                id,
                                title: None,
                                market: None,
                            },
                            updated_ms: None,
                            damaged: Some(true),
                            code: Some(error.code),
                        }),
                    }
                }
            }
        }
        good.sort_by_key(|b| (std::cmp::Reverse(b.updated_ms), b.project.id));
        bad.sort_by_key(|b| b.project.id);
        good.extend(bad);
        Ok(good)
    }

    pub fn episodes(&self, project: Uuid) -> Result<Vec<Change>> {
        let book = self.manifest(project)?;
        Ok(book
            .history
            .latest()
            .filter(|c| matches!(c.target, Target::Episode { .. }))
            .cloned()
            .collect())
    }

    pub fn manuscripts(&self, project: Uuid) -> Result<Vec<Change>> {
        let book = self.manifest(project)?;
        Ok(book
            .history
            .latest()
            .filter(|c| c.target.is_manuscript())
            .cloned()
            .collect())
    }

    pub fn sources(&self, project: Uuid, operations: Vec<Uuid>) -> Result<Vec<Page>> {
        if operations.is_empty() || operations.len() > 32 {
            return Err(Error::new("range", "请分批读取正文"));
        }
        let book = self.manifest(project)?;
        let current: std::collections::HashMap<_, _> = book
            .history
            .latest()
            .filter(|c| c.target.is_manuscript())
            .map(|c| (c.operation, c))
            .collect();
        let dir = self.dir(project);
        operations
            .into_iter()
            .map(|id| match current.get(&id) {
                Some(change) => page(&dir, change),
                None => Err(Error::new("stale_inputs", "原文已变动，请刷新后再读")),
            })
            .collect()
    }

    pub fn read(&self, target: Target) -> Result<Page> {
        let book = self.manifest(target.project())?;
        let last = book.history.published(target).next_back();
        match last {
            Some(change) => page(&self.dir(target.project()), change),
            None => Ok(Page {
                status: "empty",
                revision: target.at(0),
                text: String::new(),
                receipt: None,
            }),
        }
    }

    // One manifest snapshot for adopting a legacy document into a same-season episode.
    // Both the old page and the target episode basis come from the same validated history.
    pub fn legacy_snapshot(&self, source: Target, target: Target) -> Result<LegacySnapshot> {
        let Target::Season {
            project, season, ..
        } = source
        else {
            return Err(Error::new(
                "different_entry",
                "旧稿来源必须是本季已保存的大纲、总结、简报或灵感手记",
            ));
        };
        let Target::Episode {
            project: target_project,
            season: target_season,
            ..
        } = target
        else {
            return Err(Error::new("different_entry", "目标必须是同一作品同一季的分集"));
        };
        if project != target_project || season != target_season {
            return Err(Error::new(
                "different_entry",
                "旧稿来源与目标集不属于同一作品同一季",
            ));
        }
        let book = self.manifest(project)?;
        let dir = self.dir(project);
        let source_page = match book.history.published(source).next_back() {
            Some(change) => page(&dir, change)?,
            None => Page {
                status: "empty",
                revision: source.at(0),
                text: String::new(),
                receipt: None,
            },
        };
        let episode = match book.history.published(target).next_back() {
            Some(change) => {
                let head = page(&dir, change)?;
                EpisodeBasis {
                    occupied: true,
                    revision: head.revision,
                    operation: Some(change.operation),
                }
            }
            None => EpisodeBasis {
                occupied: false,
                revision: target.at(0),
                operation: None,
            },
        };
        Ok(LegacySnapshot {
            source: source_page,
            episode,
        })
    }

    pub fn history(&self, target: Target) -> Result<Vec<Change>> {
        Ok(self
            .manifest(target.project())?
            .history
            .published(target)
            .cloned()
            .collect())
    }

    pub fn lookup(&self, target: Target, operation: Uuid) -> Result<Page> {
        let book = self.manifest(target.project())?;
        let record = book
            .history
            .by_operation(operation)
            .filter(|c| c.target == target)
            .ok_or_else(|| Error::new("unknown", "没有找到本集的操作记录"))?;
        page(&self.dir(target.project()), record)
    }

    pub fn save(
        &self,
        target: Target,
        operation: Uuid,
        draft: Draft,
        dependencies: &[Dependency],
        references: &[Reference],
    ) -> Result<Page> {
        self.commit(target, operation, draft, None, dependencies, references)
    }

    pub fn restore(
        &self,
        target: Target,
        operation: Uuid,
        base: Revision,
        from: u64,
    ) -> Result<Page> {
        let book = self.manifest(target.project())?;
        let old = book.source(&self.dir(target.project()), target, from)?;
        let references = book
            .history
            .published(target)
            .find(|change| change.base + 1 == from)
            .map(|change| change.references.clone())
            .unwrap_or_default();
        self.commit(
            target,
            operation,
            Draft {
                base,
                text: old.text,
            },
            Some(from),
            &[],
            &references,
        )
    }

    fn commit(
        &self,
        target: Target,
        operation: Uuid,
        draft: Draft,
        from: Option<u64>,
        dependencies: &[Dependency],
        references: &[Reference],
    ) -> Result<Page> {
        if draft.text.trim().is_empty() {
            return Err(Error::new("empty", "空白内容未覆盖原稿"));
        }
        let dir = self.dir(target.project());
        disk::folder(&dir)?;
        let _guard = disk::lock(&dir)?;
        let mut book = self.manifest(target.project())?;
        let record = book.history.prepare(
            target,
            operation,
            &draft,
            from,
            digest(draft.text.as_bytes()),
            references.to_vec(),
        )?;

        if book.history.by_operation(operation).is_none() {
            // Validate inputs under the same project lock as publication. A replay of
            // an already accepted operation must still return its original receipt.
            book.check_inputs(&dir, dependencies)?;
            // An explicit restore can recover from a damaged current file.
            // Its source was verified above. The damaged file is left untouched.
            if from.is_none() {
                if let Some(current) = book.history.published(target).next_back() {
                    page(&dir, current)?;
                }
            }
            disk::preserve(&dir, operation, draft.text.as_bytes())?;
            book.history.append(record.clone());
            disk::publish(&dir, &serde_json::to_vec(&book)?)
                .map_err(|e| Error::uncertain(operation, e))?;
        }

        // Reopen through the normal read path, also on retries after a lost response.
        let actual = self
            .lookup(target, operation)
            .map_err(|e| Error::uncertain(operation, e.message))?;
        if actual.receipt.as_ref() != Some(&record) || actual.text != draft.text {
            return Err(Error::uncertain(operation, "读回结果与预期不符"));
        }
        if record.project_version.is_none() {
            return Err(Conflict::Edited.into());
        }
        Ok(actual)
    }
}
