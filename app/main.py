from pathlib import Path

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

FRONTEND = Path(__file__).resolve().parent.parent / "frontend"

app = FastAPI(title="Greenlight")


@app.get("/api/health")
def health():
    return {"status": "ok"}


# Keep this last. "/" matches everything, so API routes must come before it.
app.mount("/", StaticFiles(directory=FRONTEND, html=True), name="frontend")
