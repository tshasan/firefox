import json
from pathlib import Path

modes = ["baseline", "contextual", "prefetch", "adaptive"]
rows = []
expected = None
for mode in modes:
    arm = [json.loads(line) for line in Path(mode + ".jsonl").read_text().splitlines()]
    ids = {r["id"] for r in arm}
    if not arm or len(ids) != len(arm) or any(r["strategy"] != mode for r in arm):
        raise ValueError(f"Invalid or duplicate rows in {mode}")
    if expected is not None and ids != expected:
        raise ValueError(f"Unmatched tasks in {mode}")
    expected = ids
    rows.extend(arm)
if len({r["model"] for r in rows}) != 1 or any(r["cached"] is None for r in rows):
    raise ValueError("Mixed models or missing cache usage")
for m in modes:
    a = [r for r in rows if r["strategy"] == m]
    print(
        m,
        sum(r["pass"] for r in a),
        *[
            round(sum(r[k] for r in a) / len(a), 2)
            for k in (
                "input",
                "output",
                "cached",
                "tools",
                "turns",
                "commands",
                "seconds",
            )
        ],
    )
Path("zoo-comparison.html").write_text(
    """<!doctype html><meta charset=utf-8><title>PagePortal × Zoo</title>
<style>body{font:16px/1.6 system-ui;background:#f7f8fb;color:#15253a;margin:4% auto;max-width:1160px;padding:18px}h1{font-size:40px;letter-spacing:-2px;margin:0}small{color:#435974}table{width:100%;border-collapse:collapse;background:white}td,th{text-align:right;padding:10px;border-bottom:1px solid #dee5ef}td:first-child,th:first-child{text-align:left}th{font-size:13px}input{width:76px;padding:6px}b{color:#027361}em{color:#b23431}h2{margin-top:32px}p{max-width:920px}</style>
<small>FIREFOX / PP &nbsp; · &nbsp; QWEN38-FLASH-NEXT &nbsp; · &nbsp; MLPA</small>
<h1>How much work does a successful task take?</h1>
<p>Matched local Zoo tasks per strategy, one attempt each. Temperature 0, eight model turns maximum. Zoo grades the model’s structured answers and checks server activity where applicable. Failed attempts count toward all efficiency metrics.</p>
<div id="summary"></div>
<h2>Estimate cost</h2>
<p>MLPA did not supply charges. Enter USD per million tokens. Leave blank for unknown.</p>
<label>Uncached input <input type=number min=0 step=any></label> <label>Cached input <input type=number min=0 step=any></label> <label>Output <input type=number min=0 step=any></label>
<div id="prices"></div>
<h2>Task outcomes</h2><p>Each cell shows total tokens and model-requested tools. Expand to see the action sequence.</p><div id="matrix"></div>
<h2>What changed</h2>
<p>Baseline uses an overview and name lookup. Contextual adds ranked controls and query reads. Prefetch also derives a short query from the task for the opening observation. Adaptive adds line differences after same-page clicks. All strategies can page through extracted text. This is a limited JSON action loop with click, find and read. It does not exercise all Smart Window tools.</p>
<p>Tokens include cached input and output. Tokens per success divide all tokens spent by successful tasks. Commands include browser open and observations, excluding teardown. Tools count model requests including local pagination. Seconds cover the agent loop after opening. The initial arms ran concurrently. Rate-limited rows were rerun serially. Only complete attempts are counted, so elapsed time and tokens exclude abandoned attempts. This pilot tests the BiDi driver, not the Smart Window conversation. The adaptive arm adds same-page deltas, not intent routing.</p>
<script>
const rows=DATA, modes=[...new Set(rows.map(r=>r.strategy))], ids=[...new Set(rows.map(r=>r.id))];
function table(head,body){return '<table><tr>'+head.map(v=>'<th>'+v+'</th>').join('')+'</tr>'+body.map(row=>'<tr>'+row.map(v=>'<td>'+v+'</td>').join('')+'</tr>').join('')+'</table>'}
const stats=modes.map(m=>{let a=rows.filter(r=>r.strategy===m),sum=k=>a.reduce((n,r)=>n+r[k],0),n=a.length,w=sum('pass'),t=sum('input')+sum('output');return {m,n,w,t,sum}});
summary.innerHTML=table(['Strategy','Passed','Tokens/task','Uncached input','Tokens/success','Tools','Commands','Turns','Seconds'],stats.map(({m,n,w,t,sum})=>[m,w+'/'+n,Math.round(t/n),Math.round((sum('input')-sum('cached'))/n),w?Math.round(t/w):'—',...['tools','commands','turns','seconds'].map(k=>(sum(k)/n).toFixed(1))]));
matrix.innerHTML=table(['Task',...modes],ids.map(id=>[id,...modes.map(m=>{let r=rows.find(x=>x.id===id&&x.strategy===m);return '<details><summary>'+(r.pass?'<b>Pass</b>':'<em>Miss</em>')+' '+(r.input+r.output)+' / '+r.tools+'</summary>'+r.trace.join(' → ')+'</details>'})]));
document.oninput=()=>{let v=[...document.querySelectorAll('input')].map(i=>i.value);if(v.some(x=>x===''||x<0)){prices.innerHTML='';return}prices.innerHTML=table(['Strategy','USD/task','USD/success'],stats.map(({m,n,w,sum})=>{let d=((sum('input')-sum('cached'))*v[0]+sum('cached')*v[1]+sum('output')*v[2])/1e6;return [m,(d/n).toFixed(5),w?(d/w).toFixed(5):'—']}))};
</script>""".replace("DATA", json.dumps(rows).replace("<", r"\u003c"))
)
