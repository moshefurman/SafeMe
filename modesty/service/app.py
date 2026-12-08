"""HTTP wrapper around the modesty engine.

  POST /analyze   body = the image bytes   ->  verdict + analysis as JSON
  GET  /health

Only the Filter+ API talks to this service. Every request must carry the shared
key in the x-engine-key header; the service refuses to start without one.
Nothing is stored here: the image lives in memory for the length of the request.
"""
import hmac
import io
import os
import sys
import threading

from fastapi import FastAPI, Header, HTTPException, Request

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from engine import ModestyEngine  # noqa: E402

KEY = os.environ.get("ENGINE_KEY", "")
if len(KEY) < 24:
    raise SystemExit("ENGINE_KEY must be set (24 characters or more)")

MAX_BYTES = 6 * 1024 * 1024

engine = ModestyEngine()
engine.cache_path = None
lock = threading.Lock()      # the models are not thread-safe, and one image already uses every core we have

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/health")
def health():
    return {"ok": True, "probe": engine.probe is not None}


@app.post("/analyze")
async def analyze(request: Request, x_engine_key: str = Header(default="")):
    if not hmac.compare_digest(x_engine_key, KEY):
        raise HTTPException(status_code=401, detail="bad key")
    body = await request.body()
    if not body or len(body) > MAX_BYTES:
        raise HTTPException(status_code=413 if body else 400, detail="image missing or too large")
    try:
        with lock:
            engine.cache.clear()          # no cross-request memory of images
            r = engine.check(io.BytesIO(body))
            engine.cache.clear()
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=422, detail="could not read the image")
    return {
        "verdict": r.verdict,
        "score": r.score,
        "reasons": r.reasons,
        "persons": r.persons,
        "timings_ms": r.timings_ms,
    }
