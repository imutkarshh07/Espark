"""Answer a doubt from the passages we already retrieved, when no model can.

A student asked a question, retrieval found real material, and then every
model was busy. Quoting the passages that were retrieved is honest and useful:
the text is the student's own indexed material, it comes with the same source
citations as a generated answer, and it says plainly that it is a quote and not
a written explanation.

There is no invented content here. With no retrieved passage the function
returns None, and the caller keeps the provider error so the student is told
the AI is busy instead of being handed a made-up answer.
"""
import re
from typing import Any, Dict, List, Optional

MAX_EXCERPTS = 3
MAX_CHARS_PER_EXCERPT = 900

_HEADER = (
    "The AI tutor is busy right now, so here are the passages from your indexed "
    "study material that cover this question:"
)
_FOOTER = (
    "These are quoted excerpts, not a written explanation. Retry in a minute "
    "for a full step-by-step answer."
)


def _clean(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def build_grounded_answer(query: str, context_chunks: Optional[List[str]]) -> Optional[Dict[str, Any]]:
    """Turn retrieved passages into an answer dict, or None when there are none."""
    excerpts: List[str] = []
    seen = set()
    for chunk in context_chunks or []:
        if not isinstance(chunk, str):
            continue
        text = _clean(chunk)
        if len(text) < 40:
            # A fragment this short cannot answer anything on its own.
            continue
        if text in seen:
            continue
        seen.add(text)
        if len(text) > MAX_CHARS_PER_EXCERPT:
            text = text[:MAX_CHARS_PER_EXCERPT].rstrip() + "..."
        excerpts.append(f"- {text}")
        if len(excerpts) >= MAX_EXCERPTS:
            break

    if not excerpts:
        return None

    answer = "\n\n".join([_HEADER, "\n\n".join(excerpts), _FOOTER])
    return {
        "answer": answer,
        "key_takeaways": [],
        "suggested_followups": [],
        "confidence": 0.4,
    }
