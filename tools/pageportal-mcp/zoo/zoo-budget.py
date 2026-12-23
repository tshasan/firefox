"""Compare scored eight-turn and twenty-turn Zoo result directories."""

import json
import re
import sys
from pathlib import Path

MODES = ["baseline", "contextual", "prefetch", "adaptive"]
CHECKS = {
    "gov-lookup": ["dateOk", "urlOk"],
    "fee-schedule": ["total"],
    "flaky-retry": ["revenue"],
    "intake-carryover": ["docs=3/3", "oneEach", "decoys=0"],
    "dept-descent": ["open", "close", "days"],
    "breadcrumb-sibling": ["hasNumber", "decoy=false"],
    "redirect-escape": ["rev"],
    "timeout-vs-slow": ["reported"],
    "template-count": ["countOk", "salaryOk"],
    "news-thread": ["titleOk", "countOk"],
}
MILESTONES = {
    "dept-descent": ("deskVisits", "Desk visited"),
    "breadcrumb-sibling": ("siblingVisits", "Sibling page visited"),
    "redirect-escape": ("archiveServed", "Archive served"),
    "timeout-vs-slow": ("served", "Restore completed"),
    "intake-carryover": ("served", "Requirements served"),
    "flaky-retry": ("retried-in-session", "Report retried"),
    "locale-notice": ("translatedReads", "Translation accessed"),
}


def classify(row):
    task = row["id"]
    detail = row["detail"].split("fields=")[0]
    flags = dict(re.findall(r"([\w-]+)=([^\s]+)", detail))

    def check(item):
        key, _, want = item.partition("=")
        return flags.get(key) == (want or "true")

    checks = CHECKS.get(task, [])
    hit = [c for c in checks if check(c)]
    answered = row["trace"][-1] == "answer"
    if not answered:
        status = "No answer"
    elif row["pass"] or (checks and len(hit) == len(checks)):
        status = "Correct"
    elif hit:
        status = "Partial"
    elif task == "locale-notice":
        status = "Unverified"
    else:
        status = "Incorrect"
    key, label = MILESTONES.get(task, ("", ""))
    progress = flags.get(key, "0")
    row["milestone"] = (
        label
        if progress == "true" or (progress.isdigit() and int(progress) > 0)
        else ""
    )
    row["answerStatus"] = status
    row["matched"] = hit


def load(folder, budget):
    rows = []
    expected = None
    for mode in MODES:
        arm = [
            json.loads(line)
            for line in (folder / (mode + ".jsonl")).read_text().splitlines()
        ]
        ids = {r["id"] for r in arm}
        if len(ids) != 12 or len(arm) != 12 or (expected and expected != ids):
            raise ValueError(f"Unmatched or incomplete results for {mode}")
        expected = ids
        for r in arm:
            if (
                r["strategy"] != mode
                or r.get("budget", 8) != budget
                or len(r["trace"]) != r["turns"]
                or r["turns"] > budget
            ):
                raise ValueError("Invalid trace")
            if budget == 20 and (
                len(r["spans"]) != r["turns"]
                or any(
                    sum(s[k] for s in r["spans"]) != r[k]
                    for k in ("input", "output", "cached")
                )
            ):
                raise ValueError("Inconsistent turn usage")
            classify(r)
            rows.append(r)
    return rows


if __name__ == "__main__":
    old, new = [
        load(Path(folder), budget)
        for folder, budget in zip(sys.argv[1:], (8, 20), strict=True)
    ]
    if {r["id"] for r in old} != {r["id"] for r in new} or len({
        r["model"] for r in old + new
    }) != 1:
        raise ValueError("Task or model mismatch")
    for label, file in [
        ("plan-v1", "plan.jsonl"),
        ("plan-v2", "revised/plan.jsonl"),
        ("plan-v3", "v3/plan.jsonl"),
    ]:
        path = Path(sys.argv[2]) / file
        if not path.exists():
            continue
        arm = [json.loads(line) for line in path.read_text().splitlines()]
        if len(arm) != 12 or {r["id"] for r in arm} != {r["id"] for r in old}:
            raise ValueError("Incomplete plan comparison")
        for row in arm:
            if (
                row["strategy"] != ("plan-v3" if label == "plan-v3" else "plan")
                or row["model"] != old[0]["model"]
                or row["budget"] != 20
                or any(
                    sum(s[k] for s in row["spans"]) != row[k]
                    for k in ("input", "output", "cached")
                )
            ):
                raise ValueError("Invalid plan trace")
            row["strategy"] = label
            classify(row)
            new.append(row)
    payload = json.dumps([new, old]).replace("<", r"\u003c")
    template = Path(__file__).with_suffix(".html").read_text()
    Path("PagePortal-20.html").write_text(template.replace("PAYLOAD", payload))
