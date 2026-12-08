"""Deterministic partial-credit grader run by Memrank's Program grader.

Memrank sends ``{answer, rubric, ...}`` as JSON on stdin and reads
``{"score", "why"}`` from stdout. ``rubric`` is a short frozen list of required
phrases from the benchmark case. The score is the fraction of phrases found in
the answer after lowercasing and removing punctuation and extra spaces, so a
two-line rubric yields exactly 0, 0.5 or 1. No model is called.
"""

import json
import re
import sys


def normalise(text: str) -> str:
    return " ".join(re.sub(r"[^a-z0-9$%.\s]", " ", text.lower()).split())


def main() -> None:
    given = json.load(sys.stdin)
    answer = normalise(given["answer"])
    phrases = given["rubric"]
    found = [p for p in phrases if normalise(p) in answer]
    missing = [p for p in phrases if p not in found]
    print(json.dumps({"score": len(found) / len(phrases),
                      "why": f"{len(found)}/{len(phrases)} rubric phrases present; missing {missing}"}))


if __name__ == "__main__":
    main()
