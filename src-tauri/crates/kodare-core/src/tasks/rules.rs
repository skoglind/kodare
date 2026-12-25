//! What the user lets Claude Code do with the task list by itself (`tasks.*`). A guide and no
//! security boundary: the command runs as the user, who may also say `--as user`. The user's own
//! changes in Kodare are never held to them.

use serde::{Deserialize, Serialize};

/// The setting's upper bound.
pub const MAX_PER_AGENT: u32 = 20;

/// The later one is the wider.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Who {
    /// Only the user.
    User,
    /// Claude Code too.
    Claude,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRules {
    pub in_progress_per_agent: u32,
    /// Who changes the status of a task in review.
    pub in_review_by: Who,
    /// `new --top` aside.
    pub reorder_by: Who,
}

impl Default for TaskRules {
    fn default() -> Self {
        Self {
            in_progress_per_agent: 1,
            in_review_by: Who::Claude,
            reorder_by: Who::User,
        }
    }
}

/// Of one settings file; None: not set there.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnTaskRules {
    pub in_progress_per_agent: Option<u32>,
    pub in_review_by: Option<Who>,
    pub reorder_by: Option<Who>,
    /// The file, or a rule in it, cannot be used: what it does not say is then the strictest, since
    /// the user may have said so there.
    #[serde(skip)]
    pub unusable: bool,
}

impl TaskRules {
    /// The least a user can let Claude Code do.
    pub const STRICTEST: Self = Self {
        in_progress_per_agent: 1,
        in_review_by: Who::User,
        reorder_by: Who::User,
    };

    /// Rule by rule.
    fn stricter(self, other: Self) -> Self {
        Self {
            in_progress_per_agent: self.in_progress_per_agent.min(other.in_progress_per_agent),
            in_review_by: self.in_review_by.min(other.in_review_by),
            reorder_by: self.reorder_by.min(other.reorder_by),
        }
    }

    /// What `own` sets over these. Not `trusted`: it may have come with a repository and only makes
    /// them stricter.
    pub fn with(self, own: &OwnTaskRules, trusted: bool) -> Self {
        let unset = if own.unusable { Self::STRICTEST } else { self };
        let set = Self {
            in_progress_per_agent: own
                .in_progress_per_agent
                .unwrap_or(unset.in_progress_per_agent),
            in_review_by: own.in_review_by.unwrap_or(unset.in_review_by),
            reorder_by: own.reorder_by.unwrap_or(unset.reorder_by),
        };
        if trusted {
            set
        } else {
            set.stricter(self)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_project_makes_the_rules_wider_only_when_the_user_trusts_it() {
        let own = |n, who| OwnTaskRules {
            in_progress_per_agent: Some(n),
            in_review_by: Some(who),
            reorder_by: Some(who),
            unusable: false,
        };
        let rules = |n, who| TaskRules {
            in_progress_per_agent: n,
            in_review_by: who,
            reorder_by: who,
        };
        let (narrow, wide) = (rules(2, Who::User), rules(5, Who::Claude));
        assert_eq!(narrow.with(&own(5, Who::Claude), false), narrow);
        assert_eq!(narrow.with(&own(5, Who::Claude), true), wide);
        assert_eq!(wide.with(&own(2, Who::User), false), narrow);
        assert_eq!(wide.with(&OwnTaskRules::default(), false), wide);
        // What a file that cannot be used does not say.
        let broken = OwnTaskRules {
            unusable: true,
            ..OwnTaskRules::default()
        };
        for trusted in [false, true] {
            assert_eq!(wide.with(&broken, trusted), TaskRules::STRICTEST);
        }
    }
}
