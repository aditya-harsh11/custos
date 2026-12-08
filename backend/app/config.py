"""Settings read from environment variables (see .env.example at the repo root)."""

from __future__ import annotations

import os
from dataclasses import dataclass

from sqlalchemy.engine import URL

PLACEHOLDER_PREFIX = "change-me"


def _flag(name: str, default: bool) -> bool:
    value = os.environ.get(name)
    if value is None or value.strip() == "":
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _database_url() -> str:
    url = os.environ.get("DATABASE_URL", "").strip()
    if url:
        return url
    user = os.environ.get("MYSQL_USER", "").strip()
    password = os.environ.get("MYSQL_PASSWORD", "")
    database = os.environ.get("MYSQL_DATABASE", "").strip()
    if not (user and password and database):
        raise RuntimeError(
            "Set DATABASE_URL, or MYSQL_USER, MYSQL_PASSWORD and MYSQL_DATABASE "
            "(copy .env.example to .env)."
        )
    return URL.create(
        "mysql+pymysql",
        username=user,
        password=password,
        host=os.environ.get("MYSQL_HOST", "db").strip() or "db",
        port=int(os.environ.get("MYSQL_PORT", "3306")),
        database=database,
        query={"charset": "utf8mb4"},
    ).render_as_string(hide_password=False)


@dataclass(frozen=True)
class Settings:
    app_env: str
    database_url: str
    cookie_secure: bool
    seed_reviewer_password: str
    seed_approver_password: str

    @property
    def is_production(self) -> bool:
        return self.app_env == "production"

    def check(self) -> None:
        """Refuse to start a deployed server that still uses example passwords."""
        if not self.is_production:
            return
        for name, value in (
            ("MYSQL_PASSWORD", os.environ.get("MYSQL_PASSWORD", "")),
            ("SEED_REVIEWER_PASSWORD", self.seed_reviewer_password),
            ("SEED_APPROVER_PASSWORD", self.seed_approver_password),
        ):
            if value.startswith(PLACEHOLDER_PREFIX):
                raise RuntimeError(f"{name} still has the example value from .env.example")


def load_settings() -> Settings:
    app_env = os.environ.get("APP_ENV", "development").strip().lower() or "development"
    return Settings(
        app_env=app_env,
        database_url=_database_url(),
        cookie_secure=_flag("COOKIE_SECURE", app_env == "production"),
        seed_reviewer_password=os.environ.get("SEED_REVIEWER_PASSWORD", ""),
        seed_approver_password=os.environ.get("SEED_APPROVER_PASSWORD", ""),
    )
