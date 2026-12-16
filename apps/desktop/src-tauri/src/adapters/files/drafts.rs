use super::{digest, Error, Result, Shelf};
use crate::work::history::{Change, History, Market, Project};
use crate::work::Target;
use serde::Deserialize;
use std::collections::HashSet;
use std::num::NonZeroU32;
use uuid::Uuid;

const MAX_EPISODES: usize = 1000;
const MAX_EPISODE_UNITS: usize = 48_000;
const MAX_TOTAL_BYTES: usize = 8 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EpisodeDraft {
    episode: u64,
    text: String,
}

impl Shelf {
    pub fn import_drafts(
        &self,
        title: String,
        market: Market,
        episodes: Vec<EpisodeDraft>,
    ) -> Result<Project> {
        if title.trim().is_empty() {
            return Err(Error::new("title", "请填写作品名称"));
        }
        if episodes.is_empty() {
            return Err(Error::new("drafts", "请选择至少一集的正文文件"));
        }
        if episodes.len() > MAX_EPISODES {
            return Err(Error::new(
                "drafts",
                format!("一次最多导入 {MAX_EPISODES} 集散稿"),
            ));
        }
        let mut total = 0usize;
        let mut seen = HashSet::new();
        let mut sorted = Vec::with_capacity(episodes.len());
        for episode in episodes {
            let number = u32::try_from(episode.episode)
                .ok()
                .and_then(NonZeroU32::new)
                .ok_or_else(|| Error::new("drafts", "集号无效，请使用 1 到 4294967295 之间的集号"))?;
            if !seen.insert(number) {
                return Err(Error::new("drafts", format!("第 {number} 集重复出现")));
            }
            if episode.text.contains('\0') {
                return Err(Error::new(
                    "drafts",
                    format!("第 {number} 集包含 NUL 空字符，可能是 UTF-16 等非 UTF-8 文本，请另存为 UTF-8 后再导入"),
                ));
            }
            if episode.text.trim().is_empty() {
                return Err(Error::new("drafts", format!("第 {number} 集正文为空")));
            }
            if episode.text.encode_utf16().count() > MAX_EPISODE_UNITS {
                return Err(Error::new(
                    "drafts",
                    format!("第 {number} 集正文超过单集 48,000 码元上限，不会自动截断"),
                ));
            }
            let bytes = episode.text.len();
            total = total
                .checked_add(bytes)
                .ok_or_else(|| Error::new("drafts", "散稿正文合计超过 8 MiB 上限"))?;
            if total > MAX_TOTAL_BYTES {
                return Err(Error::new("drafts", "散稿正文合计超过 8 MiB 上限"));
            }
            sorted.push((number, episode.text));
        }
        sorted.sort_by_key(|(number, _)| *number);
        let id = Uuid::new_v4();
        let project = Project { id, title, market };
        let mut history = History::new(project);
        let mut texts = Vec::with_capacity(sorted.len());
        for (index, (episode, text)) in sorted.into_iter().enumerate() {
            history.append(Change {
                operation: Uuid::new_v4(),
                target: Target::Episode {
                    project: id,
                    season: NonZeroU32::new(1).expect("season one is nonzero"),
                    episode,
                },
                base: 0,
                restored_from: None,
                sha256: digest(text.as_bytes()),
                project_version: Some(index as u64 + 1),
                references: vec![],
            });
            texts.push(text);
        }
        history.validate(id)?;
        self.establish(history, &texts)
    }
}
