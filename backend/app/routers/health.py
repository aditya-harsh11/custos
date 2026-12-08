from fastapi import APIRouter
from fastapi.responses import JSONResponse
from sqlalchemy import text

from ..db import DB

router = APIRouter(tags=["health"])


@router.get("/health")
def health(db: DB):
    """Says the API and the database are up."""
    try:
        db.execute(text("SELECT 1"))
    except Exception:  # noqa: BLE001 - report, never crash
        return JSONResponse(
            status_code=503, content={"status": "error", "database": "unreachable"}
        )
    return {"status": "ok", "database": "ok"}
