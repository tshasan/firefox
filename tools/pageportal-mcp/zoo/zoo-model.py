"""Run from the Firefox AI evals checkout with its Python environment."""

import json
import os
import sys

from openai import OpenAI
from utils.fxa_utils import AuthPool
from utils.provider_config import mlpa_model_id, resolve_provider_config

model = mlpa_model_id("qwen/qwen38-flash-next")
pool = AuthPool(
    dict(mlpa_token=os.environ["MLPA_TOKEN"], fastly_token=os.environ["FASTLY_TOKEN"]),
    max_size=1,
)
try:
    creds = pool.get()
    try:
        config = resolve_provider_config("mlpa", model, creds)
        with OpenAI(**config.client_kwargs(), timeout=60, max_retries=3) as client:
            for line in sys.stdin:
                try:
                    raw = client.chat.completions.with_raw_response.create(
                        model=model,
                        messages=json.loads(line),
                        temperature=0,
                        max_tokens=450,
                    )
                    r = raw.parse()
                    u = r.usage
                    print(
                        json.dumps(
                            dict(
                                model=model,
                                text=r.choices[0].message.content or "",
                                input=u.prompt_tokens,
                                output=u.completion_tokens,
                                cached=getattr(
                                    u.prompt_tokens_details, "cached_tokens", None
                                ),
                                cost=raw.headers.get("x-litellm-response-cost"),
                            )
                        ),
                        flush=True,
                    )
                except Exception as e:
                    print(
                        json.dumps(
                            dict(
                                error=type(e).__name__,
                                status=getattr(e, "status_code", None),
                            )
                        ),
                        flush=True,
                    )
    finally:
        pool.put(creds)
finally:
    if pool.destroy():
        print("Auth cleanup failed", file=sys.stderr)
