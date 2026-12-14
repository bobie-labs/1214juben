pub mod history;

use serde::{Deserialize, Serialize};
use std::num::NonZeroU32;
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(deny_unknown_fields)]
pub struct Target {
    pub project: Uuid,
    pub season: NonZeroU32,
    pub episode: NonZeroU32,
}

impl Target {
    pub fn at(self, number: u64) -> Revision {
        Revision {
            project: self.project.to_string(),
            season: format!("s{}", self.season),
            entry: format!("ep{}", self.episode),
            number,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Revision {
    pub project: String,
    pub season: String,
    pub entry: String,
    pub number: u64,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Draft {
    pub base: Revision,
    pub text: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Conflict {
    DifferentEntry,
    Edited,
    RevisionExhausted,
    OperationReused,
    InvalidHistory,
}

impl Revision {
    pub fn same_entry(&self, other: &Self) -> bool {
        self.project == other.project && self.season == other.season && self.entry == other.entry
    }

    pub fn prepare(&self, draft: &Draft) -> Result<Revision, Conflict> {
        let base = &draft.base;
        if !self.same_entry(base) {
            return Err(Conflict::DifferentEntry);
        }
        if self.number != base.number {
            return Err(Conflict::Edited);
        }
        Ok(Revision {
            number: self
                .number
                .checked_add(1)
                .ok_or(Conflict::RevisionExhausted)?,
            ..self.clone()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draft() -> Draft {
        Draft {
            base: Revision {
                project: "last-bus".into(),
                season: "s1".into(),
                entry: "ep1".into(),
                number: 3,
            },
            text: "票号 17".into(),
        }
    }

    #[test]
    fn only_a_current_draft_can_advance_the_revision() {
        let draft = draft();
        let next = draft.base.prepare(&draft).unwrap();
        assert_eq!(next.number, 4);
        assert_eq!(next.prepare(&draft), Err(Conflict::Edited));
        assert_eq!(draft.text, "票号 17");
    }

    #[test]
    fn identical_episode_numbers_do_not_imply_the_same_target() {
        let draft = draft();
        let base = &draft.base;
        for current in [
            Revision {
                project: "other".into(),
                ..base.clone()
            },
            Revision {
                season: "s2".into(),
                ..base.clone()
            },
            Revision {
                entry: "ep2".into(),
                ..base.clone()
            },
        ] {
            assert_eq!(current.prepare(&draft), Err(Conflict::DifferentEntry));
        }
    }
}
