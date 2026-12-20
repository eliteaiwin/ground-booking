import os
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from .timestamps import IsoJSONResponse
from contextlib import asynccontextmanager

import asyncio
import logging
import shutil
import time

import aiosqlite

from .database import init_db, DATABASE_PATH
from .request_context import active_role
from .user_merge import merge_duplicate_phone_users
from .routers.users_router import ensure_super_admin_roles
from .routers import auth_router, users_router, games_router, payments_router, notifications_router, preferences_router, locations_router, discussion_router, allotments_router, gateway_router, receivers_router, impersonation_router

# Optional: path to a pre-built frontend dist folder to serve as static files.
# When set, the backend serves the SPA on all non-/api routes (same-origin, no CORS issues).
STATIC_DIR = os.environ.get("STATIC_DIR", "")


@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_db()
    try:
        async with aiosqlite.connect(DATABASE_PATH) as mdb:
            await merge_duplicate_phone_users(mdb)
            await ensure_super_admin_roles(mdb)
    except Exception:
        logging.getLogger(__name__).exception("Same-mobile merge failed")
    task = asyncio.create_task(_reminder_loop())
    yield
    task.cancel()


async def _reminder_loop():
    while True:
        try:
            async with aiosqlite.connect(DATABASE_PATH) as db:
                db.row_factory = aiosqlite.Row
                await games_router.send_tentative_reminders(db)
                await games_router.send_low_turnout_alerts(db)
                await games_router.send_tentative_moderator_alerts(db)
                await games_router._auto_progress_games(db)
                await db.commit()
        except Exception:
            logging.exception("tentative reminder loop failed")
        await asyncio.sleep(300)


_api_docs = os.environ.get("ENABLE_API_DOCS", "" if STATIC_DIR else "1") == "1"
app = FastAPI(
    title="Elite Turf Booking", lifespan=lifespan,
    docs_url="/docs" if _api_docs else None, redoc_url="/redoc" if _api_docs else None,
    openapi_url="/openapi.json" if _api_docs else None,
    default_response_class=IsoJSONResponse,
)

# Disable CORS. Do not remove this for full-stack development.
@app.middleware("http")
async def _active_role_middleware(request, call_next):
    active_role.set(request.headers.get("x-active-role", ""))
    return await call_next(request)


app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Allows all origins
    allow_credentials=True,
    allow_methods=["*"],  # Allows all methods
    allow_headers=["*"],  # Allows all headers
)

app.include_router(auth_router.router)
app.include_router(impersonation_router.router)
app.include_router(users_router.router)
app.include_router(games_router.router)
app.include_router(payments_router.router)
app.include_router(notifications_router.router)
app.include_router(preferences_router.router)
app.include_router(locations_router.router)
app.include_router(discussion_router.router)
app.include_router(allotments_router.router)
app.include_router(gateway_router.router)
app.include_router(receivers_router.router)


@app.get("/healthz")
async def healthz():
    return {"status": "ok"}


# --- Serve frontend static files when STATIC_DIR is set ---
if STATIC_DIR and Path(STATIC_DIR).is_dir():
    _static = Path(STATIC_DIR)
    _index = _static / "index.html"

    # Serve /assets (Vite build output) as static files
    _assets = _static / "assets"
    # Keep previous builds' files for a week, so a page cached before a deploy can still load its scripts.
    _archive = Path(os.environ.get("ASSET_ARCHIVE_DIR", str(Path(DATABASE_PATH).resolve().parent / "asset-archive")))

    def _archive_assets():
        try:
            _archive.mkdir(parents=True, exist_ok=True)
            now = time.time()
            for f in _archive.iterdir():
                if f.is_file() and now - f.stat().st_mtime > 7 * 86400 and not (_assets / f.name).exists():
                    f.unlink()
            if _assets.is_dir():
                for f in _assets.iterdir():
                    if f.is_file() and not (_archive / f.name).exists():
                        shutil.copyfile(f, _archive / f.name)
        except OSError:
            logging.exception("asset archive failed")

    _archive_assets()

    @app.get("/assets/{name:path}")
    async def serve_asset(name: str):
        for base in (_assets, _archive):
            path = (base / name).resolve()
            if path.is_relative_to(base.resolve()) and path.is_file():
                return FileResponse(str(path), headers={"Cache-Control": "public, max-age=31536000, immutable"})
        raise HTTPException(status_code=404, detail="Not found")

    # Catch-all: serve index.html for any non-API route (SPA routing)
    @app.get("/{full_path:path}")
    async def serve_spa(full_path: str):
        # Try to serve the exact file first (e.g. favicon.ico, manifest.json)
        if full_path and not full_path.startswith("api"):
            file_path = (_static / full_path).resolve()
            # Guard against path traversal (e.g. ../../../etc/passwd)
            if file_path.is_relative_to(_static.resolve()) and file_path.is_file():
                return FileResponse(str(file_path))
        # Fall back to index.html for SPA routing; never cache it, so a deploy is picked up on the next load.
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not found")
        return FileResponse(str(_index), headers={"Cache-Control": "no-cache"})
