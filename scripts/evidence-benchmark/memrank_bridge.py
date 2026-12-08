"""Run recorded synthetic answers through Memrank's evaluation and deterministic grading.

Reads a request JSON on stdin and writes a result JSON on stdout::

    {"arms": {"<arm>": [{"caseId", "question", "gold", "answer": <str|null>}]}}

For each arm this drives a real Memrank run, in process and offline, on the published
``memrank`` package: it writes an evaluation file whose questions carry the frozen gold and
the ``exact`` grader, creates the run with ``EvaluationService``, carries every step with
``memrank.loop.stages.drive`` (the "agent" replays the recorded answer string), then grades
each recorded answer with ``memrank.loop.judge.RunGrading``. No hosted connect,
authentication, upload or judge model is involved; ``judge=False`` is recorded on the run.

A case with ``answer: null`` has no recorded answer. It is left out of the Memrank run and
reported as unknown, never scored as zero.
"""

from __future__ import annotations

import importlib.metadata
import json
import os
import sys
import tempfile
from pathlib import Path

PINNED_VERSION = "0.6.3"


def _require_pinned_memrank() -> None:
    """Refuse before any version-specific import when memrank is missing or not the pinned release."""
    try:
        installed = importlib.metadata.version("memrank")
    except importlib.metadata.PackageNotFoundError:
        sys.exit(f"memrank is not installed in this interpreter; install memrank=={PINNED_VERSION}")
    if installed != PINNED_VERSION:
        sys.exit(f"memrank {installed} is installed; this benchmark needs memrank=={PINNED_VERSION}")


_require_pinned_memrank()

import memrank  # noqa: E402  (imported only after the version check)
from memrank.loop.judge import RunGrading, definition_of  # noqa: E402
from memrank.loop.stages import Ceilings, Stages, drive  # noqa: E402
from memrank.service.engine import EvaluationService  # noqa: E402
from memrank.service.protocol import AgentRef, Op, RunCreate, StepResult  # noqa: E402
from memrank.service.store import FolderRunStore  # noqa: E402

GRADER = "exact"
RUBRIC_PROGRAM = Path(__file__).with_name("rubric_grader.py")


def _case(row: dict) -> dict:
    """Exact grading by default; a case with a frozen rubric is graded by the rubric program."""
    case = {"id": row["caseId"], "question": row["question"], "answer": [row["gold"]]}
    if row.get("rubric"):
        case["rubric"] = row["rubric"]
        case["grade"] = {"command": ["{python}", str(RUBRIC_PROGRAM)]}
    return case


def _evaluation_file(directory: Path, arm: str, rows: list[dict]) -> Path:
    """An evaluation file with one single-question case per recorded answer."""
    cases = [_case(row) for row in rows]
    path = directory / f"{arm}.json"
    path.write_text(json.dumps({"name": f"evidence-{arm}", "version": "1", "grade": GRADER,
                                "cases": cases}), encoding="utf-8")
    return path


def _run_arm(arm: str, rows: list[dict], work: Path) -> tuple[dict, dict]:
    """Drive and grade one arm; returns (per-case results, call counts)."""
    answers = {row["caseId"]: row["answer"] for row in rows}
    service = EvaluationService(FolderRunStore(work / "runs"))
    spec = str(_evaluation_file(work, arm, rows))
    created = service.create(RunCreate(evaluation=spec, agent=AgentRef(name=f"recorded-{arm}"),
                                       judge=False))
    run_id = created.run_id
    service.begin(run_id)
    carried: dict[str, int] = {}

    def carry(step):
        carried[step.op.value] = carried.get(step.op.value, 0) + 1
        if step.op is Op.ASK:
            return StepResult(answer=answers[step.case_id], elapsed_ms=0.0)
        return StepResult(ok=True, elapsed_ms=0.0)

    drive(Stages(next=lambda pool: service.next(run_id, pool), carry=carry,
                 post=lambda step, result: service.post(run_id, step.step_id, result)),
          Ceilings.resolve(1))
    result = service.result(run_id)
    grading = RunGrading(definition=definition_of(result), model=None)
    graded = {}
    for case in result.cases:
        for question in case.questions:
            verdict = grading.grade(question)
            graded[case.case_id] = {"answer": question.answer, "score": verdict["score"],
                               "passed": verdict["passed"], "rationale": verdict["rationale"],
                               "grader": type(grading.definition.grader_for(question)).__name__}
    return graded, {"runId": run_id, "questionsCreated": created.questions, **carried}


def main() -> None:
    request = json.load(sys.stdin)
    out: dict = {"arms": {}, "receipt": {
        "memrankVersion": importlib.metadata.version("memrank"),
        "memrankModule": str(Path(memrank.__file__).parent),
        "python": sys.version.split()[0],
        "path": "EvaluationService + loop.stages.drive + loop.judge.RunGrading (in process, judge=False)",
        "grader": f"{GRADER}; Program ({RUBRIC_PROGRAM.name}) for cases with a rubric",
        "workspace": None, "environmentLeaked": False, "runs": {}}}
    out["receipt"]["environmentLeaked"] = "EVIDENCE_BENCHMARK_SECRET" in os.environ
    with tempfile.TemporaryDirectory(prefix="evidence-benchmark-memrank-") as tmp:
        out["receipt"]["workspace"] = tmp
        for arm, rows in request["arms"].items():
            supplied = [r for r in rows if r["answer"] is not None]
            graded, calls = _run_arm(arm, supplied, Path(tmp)) if supplied else ({}, {})
            out["receipt"]["runs"][arm] = {**calls, "graded": len(graded),
                                           "noAnswer": len(rows) - len(supplied)}
            out["arms"][arm] = {row["caseId"]: graded.get(row["caseId"]) for row in rows}
    json.dump(out, sys.stdout, indent=2)


if __name__ == "__main__":
    main()
