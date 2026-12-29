//! Recheck protected words and paragraph references for review only.
//! Normal document patches keep their original strict scoping.
use super::{Error, HashSet, Manuscript, PatchOperation, Quote, Result, Word};

impl Quote {
    fn clear_paragraph(&mut self) {
        match self {
            Self::Exact(at) => at.paragraph = None,
            Self::Span { from, through } => {
                from.paragraph = None;
                through.paragraph = None;
            }
        }
    }
}

impl PatchOperation {
    pub(crate) fn unscoped(&self) -> Self {
        let mut operation = self.clone();
        match &mut operation {
            Self::Pause { at, .. } | Self::Delete { at, .. } | Self::Replace { at, .. } => {
                at.clear_paragraph()
            }
            Self::Move { at, before, .. } => {
                at.clear_paragraph();
                if let Some(to) = before {
                    to.clear_paragraph();
                }
            }
        }
        operation
    }
}

impl Manuscript {
    pub(crate) fn suggestion_words(&self, anchor: &Quote) -> Result<&[Word]> {
        let words = self.quote(anchor)?;
        let keep: HashSet<_> = self
            .marks
            .iter()
            .filter(|m| m.kind == "keep")
            .flat_map(|m| m.anchor.ids.iter())
            .collect();
        if words.iter().any(|word| keep.contains(&word.id)) {
            return Err(Error::new(
                "PROTECTED_TEXT",
                "建议涉及必留标记，请先核对原话。",
            ));
        }
        Ok(words)
    }
}
