from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from app import auth, items

FRONTEND = Path(__file__).resolve().parent.parent / "frontend"

app = FastAPI(title="Greenlight")


@app.middleware("http")
async def finish_response(request: Request, call_next):
    response = await call_next(request)

    # Set in auth.py after a sign in or a refresh. Doing it here means the new cookies
    # are saved even when the route itself ends in an error.
    session = getattr(request.state, "new_session", None)
    if session:
        auth.save_session(request, response, session)

    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "same-origin"
    # API answers are never stored. Page files are checked for a newer version on every load.
    response.headers["Cache-Control"] = "no-store" if request.url.path.startswith("/api") else "no-cache"
    if request.url.path != "/docs":  # the API docs page loads its scripts from a CDN
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
        )
    return response


@app.exception_handler(RequestValidationError)
async def show_first_problem(request: Request, error: RequestValidationError):
    """FastAPI returns a long list by default. People only need one clear sentence."""
    problem = error.errors()[0]
    if problem["loc"][0] == "path":
        return JSONResponse({"detail": "This item was not found in your workspace."}, status_code=404)
    if problem["type"] == "value_error":
        return JSONResponse({"detail": problem["msg"].removeprefix("Value error, ")}, status_code=422)
    return JSONResponse({"detail": f"Check this field: {problem['loc'][-1]}."}, status_code=422)


@app.get("/api/health")
def health():
    return {"status": "ok"}


app.include_router(auth.router)
app.include_router(items.router)

# Keep this last. "/" matches everything, so API routes must come before it.
app.mount("/", StaticFiles(directory=FRONTEND, html=True), name="frontend")
