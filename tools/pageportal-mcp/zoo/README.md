# Zoo evaluation

Use Node 22 or newer and a Firefox build containing the PagePortal BiDi
query and contextual options. From the Firefox checkout, with this tool's
dependencies installed, run

```sh
git clone https://github.com/bgrins/zoo-sites.git /tmp/zoo-sites
git -C /tmp/zoo-sites checkout d5c1c9bea8c12ee8865f737d01dc59f6a251c631
npm ci --prefix /tmp/zoo-sites --ignore-scripts
node tools/pageportal-mcp/zoo.mjs /tmp/zoo-sites "$FIREFOX_BIN"
```

The runner starts a temporary headless profile and a loopback fixture server
per task. Append `handbook` or `flaky-retry` to select one driver. It prints
Zoo validator results as JSON lines and exits nonzero on failure. These
scripted checks exercise focused passages and contextual button lookup,
clicks and retries without a model. They do not measure agent accuracy.

## Model pilot

Set EVALS_DIR to a Firefox AI evals checkout with its configured .env and .venv.
Run the following from the Firefox root. Each attempt uses up to 20 MLPA
requests. The four arms use a fresh profile per arm and a fresh server per task.

```sh
export EVALS_DIR=/path/to/evals
for arm in baseline contextual prefetch adaptive; do
  PP_STRATEGY=$arm node tools/pageportal-mcp/zoo.mjs /tmp/zoo-sites "$FIREFOX_BIN" \
    > "$arm.jsonl"
done
```

The default model suite contains 12 tasks. Append task IDs to run a subset.
Run `tools/pageportal-mcp/zoo/zoo-report.py` from the directory with all four JSONL files to generate
zoo-comparison.html. The pilot measures a bounded click and read loop with
structured JSON decisions. It excludes browser startup and the initial open
from elapsed seconds. A missing provider charge is recorded as null.


## Trace comparison

Set `PP_TRACE=1` to save observations and responses. Keep traces local.
Use `PP_TURNS=8` and `PP_TURNS=20` in separate output directories. Each
directory must contain all four strategies on the same 12 tasks.

Run `python3 tools/pageportal-mcp/zoo/zoo-budget.py OLD NEW` from the Firefox
root. It writes `PagePortal-20.html` in the current directory. Optional
20-turn arms in NEW are `plan.jsonl` (historical v1), `revised/plan.jsonl`
(`PP_STRATEGY=plan`), and `v3/plan.jsonl` (`PP_STRATEGY=plan-v3`).

For a scripted check of click, retry, verify and extract, leave
`PP_STRATEGY` unset and run the smoke command with `PP_PLAN_SMOKE=1`.
