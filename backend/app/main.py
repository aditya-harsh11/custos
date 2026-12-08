"""The Custos API. Every route lives under /api."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response

from .ai.model import ModelError
from .config import Settings, load_settings
from .db import SessionLocal, create_tables, init_engine, wait_for_database
from .routers import attacks, auth, chatbots, decisions, health, runs
from .runner import recover_interrupted_runs
from .security import LoginLimiter
from .seed import seed

log = logging.getLogger("custos")

MODEL_DOWN = "The model is not responding. Try again in a few minutes."
SERVER_ERROR = "Something went wrong on the server. Please try again."
NEEDS_JSON = "Send the request body as JSON with Content-Type: application/json."


def _validation_message(exc: RequestValidationError) -> str:
    """Turn FastAPI's list of errors into one readable sentence."""
    parts = []
    for err in exc.errors()[:3]:
        loc = ".".join(str(p) for p in err.get("loc", ()) if p != "body")
        msg = str(err.get("msg", "is not valid"))
        parts.append(f"{loc}: {msg}" if loc else msg)
    return "; ".join(parts) or "The request is not valid."


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or load_settings()
    settings.check()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        engine = init_engine(settings.database_url)
        wait_for_database(engine, attempts=1 if settings.database_url.startswith("sqlite") else 30)
        create_tables(engine)
        with SessionLocal() as db:
            recover_interrupted_runs(db)
            seed(db, settings)
        yield

    app = FastAPI(title="Custos API", lifespan=lifespan, docs_url="/api/docs", openapi_url="/api/openapi.json")
    app.state.settings = settings
    app.state.login_limiter = LoginLimiter()

    @app.middleware("http")
    async def require_json(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        # Every POST must be JSON. Together with SameSite cookies this stops
        # plain HTML forms on other sites from sending requests as a user.
        if request.method in {"POST", "PUT", "PATCH", "DELETE"} and request.url.path.startswith("/api"):
            content_type = request.headers.get("content-type", "")
            if content_type.split(";")[0].strip().lower() != "application/json":
                return JSONResponse(status_code=415, content={"detail": NEEDS_JSON})
        return await call_next(request)

    @app.exception_handler(RequestValidationError)
    async def on_validation(_: Request, exc: RequestValidationError) -> JSONResponse:
        return JSONResponse(status_code=422, content={"detail": _validation_message(exc)})

    @app.exception_handler(ModelError)
    async def on_model_error(_: Request, exc: ModelError) -> JSONResponse:
        log.warning("model error: %s", exc)
        return JSONResponse(status_code=503, content={"detail": MODEL_DOWN})

    @app.exception_handler(Exception)
    async def on_error(_: Request, exc: Exception) -> JSONResponse:
        log.exception("unhandled error", exc_info=exc)
        return JSONResponse(status_code=500, content={"detail": SERVER_ERROR})

    app.include_router(health.router, prefix="/api")
    app.include_router(auth.router, prefix="/api")
    app.include_router(chatbots.router, prefix="/api")
    app.include_router(runs.router, prefix="/api")
    app.include_router(attacks.router, prefix="/api")
    app.include_router(decisions.router, prefix="/api")
    return app


def build() -> FastAPI:
    """Entry point for uvicorn (`app.main:build`, with --factory)."""
    logging.basicConfig(level=logging.INFO)
    return create_app()
