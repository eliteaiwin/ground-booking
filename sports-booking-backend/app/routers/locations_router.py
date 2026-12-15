from fastapi import APIRouter, Depends, HTTPException, UploadFile, File
from fastapi.responses import FileResponse
from pydantic import BaseModel
from typing import Optional, List
import aiosqlite
import httpx
import json
import math
import os
import re
import uuid
from urllib.parse import unquote, urlparse
from pathlib import Path
from datetime import datetime, timedelta, timezone

from ..database import get_db
from ..auth import get_current_user_id
from ..pitches import group_ancestors, group_parents
from ..currency import currency_for_country

UPLOAD_DIR = Path(os.environ.get("UPLOAD_DIR", "/data/uploads" if os.path.exists("/data") else "./uploads"))
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

router = APIRouter(prefix="/api/locations", tags=["locations"])


async def require_admin_or_moderator(user_id: int, db: aiosqlite.Connection):
    cursor = await db.execute(
        "SELECT role FROM user_roles WHERE user_id = ? AND role IN ('admin', 'moderator')", (user_id,)
    )
    if not await cursor.fetchone():
        raise HTTPException(status_code=403, detail="Admin or Moderator access required")


async def require_admin(user_id: int, db: aiosqlite.Connection):
    cursor = await db.execute("SELECT role FROM user_roles WHERE user_id = ? AND role = 'admin'", (user_id,))
    if not await cursor.fetchone():
        raise HTTPException(status_code=403, detail="Admin access required")


async def require_admin_or_ground_management(user_id: int, db: aiosqlite.Connection):
    cursor = await db.execute(
        "SELECT role FROM user_roles WHERE user_id = ? AND role IN ('admin', 'ground_management')", (user_id,)
    )
    if not await cursor.fetchone():
        raise HTTPException(status_code=403, detail="Admin or Ground Management access required")


class AddLocationRequest(BaseModel):
    name: str


class AddGroundRequest(BaseModel):
    name: str
    location: str
    moderator_user_ids: List[int] = []


class AssignModeratorLocationRequest(BaseModel):
    user_id: int
    location: str
    ground_name: str = ""
    sport_type: str = ""


class RemoveModeratorLocationRequest(BaseModel):
    user_id: int
    location: str
    ground_name: str = ""
    sport_type: str = ""


class AssignGroundManagementRequest(BaseModel):
    user_id: int
    ground_id: int


class RenameLocationRequest(BaseModel):
    new_name: str


class RenameGroundRequest(BaseModel):
    new_name: str


class JoinGroundRequest(BaseModel):
    ground_id: int
    sports: str = ""
    message: str = ""


class ReviewJoinRequest(BaseModel):
    assigned_role: str = "user"  # 'user' or 'readonly'
    max_nominations: int = 0  # 0 = unlimited, >0 = max nominations per game (includes self)


SPORT_CODE_MAP = {
    "soccer": "SC",
    "football": "SC",
    "cricket": "CC",
    "badminton": "BD",
    "basketball": "BK",
    "hockey": "HK",
    "pickleball": "PB",
    "tennis": "TN",
    "swimming": "SW",
}


async def generate_ground_code(db: aiosqlite.Connection) -> str:
    """Generate next ground code like G001, G002, etc."""
    cursor = await db.execute(
        "SELECT ground_code FROM grounds WHERE ground_code != '' ORDER BY ground_code DESC LIMIT 1"
    )
    row = await cursor.fetchone()
    if row and row["ground_code"]:
        # Extract number from G001
        code = row["ground_code"]
        num_part = ''.join(c for c in code if c.isdigit())
        next_num = int(num_part) + 1 if num_part else 1
    else:
        next_num = 1
    return f"G{next_num:03d}"


async def generate_game_code(db: aiosqlite.Connection, sport_type: str) -> str:
    """Generate next game code like SC01, CC05, etc."""
    prefix = SPORT_CODE_MAP.get(sport_type.lower(), "GM")
    cursor = await db.execute(
        "SELECT game_code FROM games WHERE game_code LIKE ? ORDER BY game_code DESC LIMIT 1",
        (f"{prefix}%",)
    )
    row = await cursor.fetchone()
    if row and row["game_code"]:
        code = row["game_code"]
        num_part = ''.join(c for c in code[len(prefix):] if c.isdigit())
        next_num = int(num_part) + 1 if num_part else 1
    else:
        next_num = 1
    return f"{prefix}{next_num:02d}"


# --- Locations ---

@router.get("")
async def list_locations(
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    cursor = await db.execute("SELECT * FROM locations ORDER BY name")
    rows = await cursor.fetchall()
    return [{"id": r["id"], "name": r["name"], "created_at": r["created_at"]} for r in rows]


@router.post("")
async def add_location(
    req: AddLocationRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    await require_admin_or_moderator(user_id, db)
    try:
        cursor = await db.execute(
            "INSERT INTO locations (name, created_by) VALUES (?, ?)",
            (req.name, user_id)
        )
        await db.commit()
        return {"id": cursor.lastrowid, "name": req.name, "message": "Location added"}
    except Exception:
        raise HTTPException(status_code=400, detail="Location already exists")


# --- Grounds ---

@router.get("/grounds/search")
async def search_grounds_public(
    location: Optional[str] = None,
    ground_name: Optional[str] = None,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Public endpoint: any user can search grounds and see moderators + phone numbers."""
    query = "SELECT * FROM grounds WHERE is_approved = 1"
    params: list = []
    if location:
        query += " AND location = ?"
        params.append(location)
    if ground_name:
        escaped = ground_name.replace('%', '\\%').replace('_', '\\_')
        query += " AND (name LIKE ? ESCAPE '\\' OR location LIKE ? ESCAPE '\\')"
        params.extend([f"%{escaped}%", f"%{escaped}%"])
    query += " ORDER BY location, name"
    cursor = await db.execute(query, params)
    grounds_rows = await cursor.fetchall()

    results = []
    for g in grounds_rows:
        # Get moderators for this ground
        mod_cursor = await db.execute(
            """SELECT ml.*, u.name as user_name, u.phone as user_phone
               FROM moderator_locations ml JOIN users u ON ml.user_id = u.id
               WHERE ml.location = ? AND (ml.ground_name = ? OR ml.ground_name = '')
               ORDER BY u.name""",
            (g["location"], g["name"])
        )
        mod_rows = await mod_cursor.fetchall()
        moderators = [
            {
                "user_id": m["user_id"],
                "name": m["user_name"],
                "phone": m["user_phone"],
                "sport_type": m["sport_type"] or "All Sports",
            }
            for m in mod_rows
        ]
        ground_code = ""
        try:
            ground_code = g["ground_code"] or ""
        except Exception:
            pass
        # Get distinct sport types played on this ground
        display_name = f"{g['location']} - {g['name']}"
        sport_cursor = await db.execute(
            "SELECT DISTINCT sport_type FROM games WHERE (ground_name = ? OR ground_name = ?) AND sport_type != '' ORDER BY sport_type",
            (display_name, g["name"])
        )
        sport_rows = await sport_cursor.fetchall()
        sport_types = [s["sport_type"] for s in sport_rows]
        # Also include sport types from moderator assignments
        for m in mod_rows:
            st = m["sport_type"] or ""
            if st and st.lower() not in [x.lower() for x in sport_types] and st.lower() != "all sports":
                sport_types.append(st)
        # Check if current user is already a member of this ground
        member_cursor = await db.execute(
            "SELECT 1 FROM ground_members WHERE user_id = ? AND ground_id = ?",
            (user_id, g["id"])
        )
        is_member = await member_cursor.fetchone() is not None
        # Also check if user is a moderator or ground manager for this ground
        mod_check = await db.execute(
            "SELECT 1 FROM moderator_locations WHERE user_id = ? AND location = ? AND (ground_name = ? OR ground_name = '')",
            (user_id, g["location"], g["name"])
        )
        is_mod_for_ground = await mod_check.fetchone() is not None
        gm_check = await db.execute(
            "SELECT 1 FROM ground_management_assignments WHERE user_id = ? AND ground_id = ?",
            (user_id, g["id"])
        )
        is_gm_for_ground = await gm_check.fetchone() is not None
        # Check if user has admin role
        admin_check = await db.execute(
            "SELECT 1 FROM user_roles WHERE user_id = ? AND role = 'admin'", (user_id,)
        )
        is_admin_user = await admin_check.fetchone() is not None
        # Get main photo for this ground
        photo_cursor = await db.execute(
            "SELECT filename FROM ground_photos WHERE ground_id = ? AND is_main = 1 LIMIT 1",
            (g["id"],)
        )
        photo_row = await photo_cursor.fetchone()
        main_photo = photo_row["filename"] if photo_row else ""
        results.append({
            "id": g["id"],
            "name": g["name"],
            "location": g["location"],
            "ground_code": ground_code,
            "ground_code_display": f"{ground_code}-{g['location']}-{g['name']}".replace(' ', '') if ground_code else "",
            "display_name": f"{g['location']} - {g['name']}",
            "is_approved": g["is_approved"],
            "sport_types": sport_types,
            "moderators": moderators,
            "is_member": is_member,
            "is_mod_or_admin": is_mod_for_ground or is_gm_for_ground or is_admin_user,
            "main_photo": main_photo,
        })
    return results


@router.get("/grounds")
async def list_grounds(
    location: Optional[str] = None,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    if location:
        cursor = await db.execute(
            "SELECT * FROM grounds WHERE location = ? AND is_approved = 1 ORDER BY name", (location,)
        )
    else:
        cursor = await db.execute("SELECT * FROM grounds WHERE is_approved = 1 ORDER BY location, name")
    rows = await cursor.fetchall()
    result = []
    for r in rows:
        ground_code = ""
        try:
            ground_code = r["ground_code"] or ""
        except Exception:
            pass
        # Get main photo
        photo_cursor = await db.execute(
            "SELECT filename FROM ground_photos WHERE ground_id = ? AND is_main = 1 LIMIT 1",
            (r["id"],)
        )
        photo_row = await photo_cursor.fetchone()
        main_photo = photo_row["filename"] if photo_row else ""
        result.append({
            "id": r["id"],
            "name": r["name"],
            "location": r["location"],
            "ground_code": ground_code,
            "ground_code_display": f"{ground_code}-{r['location']}-{r['name']}".replace(' ', '') if ground_code else "",
            "display_name": f"{r['location']} - {r['name']}",
            "currency": currency_for_country(r["country_code"]),
            "is_approved": r["is_approved"],
            "created_at": r["created_at"],
            "main_photo": main_photo,
            "sports": [x for x in (r["sports"] or "").split(",") if x],
            "pitch_layouts": {
                sport: entry.get("pitches", [])
                for sport, entry in _parse_amenities(r["sport_details"]).items()
                if isinstance(entry, dict) and entry.get("pitches")
            },
        })
    return result


@router.post("/grounds")
async def add_ground(
    req: AddGroundRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    await require_admin_or_ground_management(user_id, db)

    # At least one moderator is required when adding a new ground
    if not req.moderator_user_ids:
        raise HTTPException(status_code=400, detail="At least one moderator must be assigned when adding a new ground")

    # Check if user is admin
    cursor = await db.execute("SELECT role FROM user_roles WHERE user_id = ? AND role = 'admin'", (user_id,))
    is_admin = await cursor.fetchone() is not None
    approved = 1  # auto-approve for now

    # Generate unique ground code
    ground_code = await generate_ground_code(db)

    try:
        cursor = await db.execute(
            "INSERT INTO grounds (name, location, created_by, is_approved, ground_code) VALUES (?, ?, ?, ?, ?)",
            (req.name, req.location, user_id, approved, ground_code)
        )
        await db.commit()

        ground_id = cursor.lastrowid

        # Assign moderators to this ground
        for mod_user_id in req.moderator_user_ids:
            # Auto-grant moderator role if user doesn't already have it
            await db.execute(
                "INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'moderator')",
                (mod_user_id,)
            )
            # Create moderator-location assignment for this ground
            await db.execute(
                "INSERT OR IGNORE INTO moderator_locations (user_id, location, ground_name, sport_type) VALUES (?, ?, ?, '')",
                (mod_user_id, req.location, req.name)
            )
        await db.commit()

        # If not admin, notify admins about new ground
        if not is_admin:
            admin_cursor = await db.execute(
                "SELECT user_id FROM user_roles WHERE role = 'admin'"
            )
            admins = await admin_cursor.fetchall()
            for admin in admins:
                await db.execute(
                    "INSERT INTO notifications (user_id, type, message) VALUES (?, 'new_ground', ?)",
                    (admin["user_id"], f"New ground added: {req.location} - {req.name}. Please review.")
                )
            await db.commit()

        return {
            "id": ground_id,
            "name": req.name,
            "location": req.location,
            "ground_code": ground_code,
            "display_name": f"{req.location} - {req.name}",
            "ground_code_display": f"{ground_code}-{req.location}-{req.name}".replace(' ', ''),
            "message": "Ground added"
        }
    except Exception:
        raise HTTPException(status_code=400, detail="Ground already exists for this location")


# --- Rename Location (admin only) ---

@router.put("/{location_id}/rename")
async def rename_location(
    location_id: int,
    req: RenameLocationRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    await require_admin(user_id, db)
    cursor = await db.execute("SELECT * FROM locations WHERE id = ?", (location_id,))
    loc = await cursor.fetchone()
    if not loc:
        raise HTTPException(status_code=404, detail="Location not found")
    old_name = loc["name"]
    try:
        await db.execute("UPDATE locations SET name = ? WHERE id = ?", (req.new_name, location_id))
        # Update references in grounds and moderator_locations
        await db.execute("UPDATE grounds SET location = ? WHERE location = ?", (req.new_name, old_name))
        await db.execute("UPDATE moderator_locations SET location = ? WHERE location = ?", (req.new_name, old_name))
        # Update game ground_name references that use "{location} - {ground}" format
        await db.execute("UPDATE games SET ground_name = REPLACE(ground_name, ?, ?) WHERE ground_name LIKE ?", (old_name + ' - ', req.new_name + ' - ', old_name + ' - %'))
        await db.commit()
        return {"message": "Location renamed", "old_name": old_name, "new_name": req.new_name}
    except Exception:
        raise HTTPException(status_code=400, detail="Location name already exists")


# --- Rename Ground (admin or moderator of that ground) ---

@router.put("/grounds/{ground_id}/rename")
async def rename_ground(
    ground_id: int,
    req: RenameGroundRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    await require_admin_or_moderator(user_id, db)
    cursor = await db.execute("SELECT * FROM grounds WHERE id = ?", (ground_id,))
    ground = await cursor.fetchone()
    if not ground:
        raise HTTPException(status_code=404, detail="Ground not found")

    # Check if moderator has access to this ground
    admin_cursor = await db.execute("SELECT role FROM user_roles WHERE user_id = ? AND role = 'admin'", (user_id,))
    is_admin = await admin_cursor.fetchone() is not None
    if not is_admin:
        mod_cursor = await db.execute(
            "SELECT id FROM moderator_locations WHERE user_id = ? AND location = ? AND (ground_name = ? OR ground_name = '')",
            (user_id, ground["location"], ground["name"])
        )
        if not await mod_cursor.fetchone():
            raise HTTPException(status_code=403, detail="You are not a moderator for this ground")

    old_name = ground["name"]
    try:
        await db.execute("UPDATE grounds SET name = ? WHERE id = ?", (req.new_name, ground_id))
        # Update moderator_locations references
        await db.execute(
            "UPDATE moderator_locations SET ground_name = ? WHERE location = ? AND ground_name = ?",
            (req.new_name, ground["location"], old_name)
        )
        # Update game ground_name references
        old_display = f"{ground['location']} - {old_name}"
        new_display = f"{ground['location']} - {req.new_name}"
        await db.execute("UPDATE games SET ground_name = ? WHERE ground_name = ?", (new_display, old_display))
        await db.execute("UPDATE games SET ground_name = ? WHERE ground_name = ?", (req.new_name, old_name))
        await db.commit()
        return {"message": "Ground renamed", "old_name": old_name, "new_name": req.new_name}
    except Exception:
        raise HTTPException(status_code=400, detail="Ground name already exists for this location")


# --- Delete Ground (admin only, no games played) ---

@router.delete("/grounds/{ground_id}")
async def delete_ground(
    ground_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    await require_admin(user_id, db)
    cursor = await db.execute("SELECT * FROM grounds WHERE id = ?", (ground_id,))
    ground = await cursor.fetchone()
    if not ground:
        raise HTTPException(status_code=404, detail="Ground not found")

    # Check if any game was played on this ground
    display_name = f"{ground['location']} - {ground['name']}"
    game_cursor = await db.execute(
        "SELECT id FROM games WHERE ground_name = ? OR ground_name = ?",
        (display_name, ground["name"])
    )
    if await game_cursor.fetchone():
        raise HTTPException(status_code=400, detail="Cannot delete ground: games have been played on it")

    # Remove moderator assignments for this ground
    await db.execute(
        "DELETE FROM moderator_locations WHERE location = ? AND ground_name = ?",
        (ground["location"], ground["name"])
    )
    await db.execute("DELETE FROM grounds WHERE id = ?", (ground_id,))
    await db.commit()
    return {"message": "Ground deleted"}


# --- Ground Players: see who played/is voting on a ground for a sport ---

@router.get("/grounds/{ground_id}/players")
async def get_ground_players(
    ground_id: int,
    sport_type: Optional[str] = None,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    cursor = await db.execute("SELECT * FROM grounds WHERE id = ?", (ground_id,))
    ground = await cursor.fetchone()
    if not ground:
        raise HTTPException(status_code=404, detail="Ground not found")

    display_name = f"{ground['location']} - {ground['name']}"
    # Find games on this ground
    query = "SELECT * FROM games WHERE (ground_name = ? OR ground_name = ?)"
    params: list = [display_name, ground["name"]]
    if sport_type:
        query += " AND sport_type = ?"
        params.append(sport_type)
    query += " ORDER BY game_date DESC, game_time DESC"

    game_cursor = await db.execute(query, params)
    game_rows = await game_cursor.fetchall()

    games_info = []
    for g in game_rows:
        players_cursor = await db.execute(
            """SELECT gp.status, gp.position, u.name, u.id as user_id
               FROM game_players gp JOIN users u ON gp.user_id = u.id
               WHERE gp.game_id = ? ORDER BY COALESCE(gp.list_at, gp.joined_at), gp.id""",
            (g["id"],)
        )
        players = await players_cursor.fetchall()
        games_info.append({
            "game_id": g["id"],
            "title": g["title"],
            "sport_type": g["sport_type"],
            "status": g["status"],
            "game_date": g["game_date"],
            "game_time": g["game_time"],
            "players": [
                {"user_id": p["user_id"], "name": p["name"], "status": p["status"], "position": p["position"] or ""}
                for p in players
            ]
        })

    from .games_router import _build_rankings
    from .auth_router import age_from_dob

    stats: dict[int, dict] = {}
    for gname in {display_name, ground["name"]}:
        for r in await _build_rankings(db, ground_name=gname, sport_type=sport_type or None):
            st = stats.setdefault(r["user_id"], {"potd_wins": 0, "games_played": 0, "goals": 0})
            st["potd_wins"] += r.get("potd_wins", 0) or 0
            st["games_played"] += r.get("games_played", 0) or 0
            st["goals"] += r.get("total_goals", 0) or 0
    gnames = list({display_name, ground["name"]})
    gp_sql = f"""SELECT gp.user_id, COUNT(DISTINCT gp.game_id) AS n FROM game_players gp
                  JOIN games g ON g.id = gp.game_id
                  WHERE gp.status = 'selected' AND g.status = 'completed'
                    AND g.ground_name IN ({",".join("?" * len(gnames))})"""
    gp_params: list = list(gnames)
    if sport_type:
        gp_sql += " AND g.sport_type = ?"
        gp_params.append(sport_type)
    for r in await (await db.execute(gp_sql + " GROUP BY gp.user_id", gp_params)).fetchall():
        stats.setdefault(r["user_id"], {"potd_wins": 0, "games_played": 0, "goals": 0})["games_played"] = r["n"]

    order: list[int] = []
    for g in games_info:
        for p in g["players"]:
            if p["user_id"] not in order:
                order.append(p["user_id"])
    players = []
    if order:
        marks = ",".join("?" * len(order))
        cursor = await db.execute(
            f"SELECT id, name, display_name, sports, date_of_birth, profile_pic FROM users WHERE id IN ({marks})",
            order,
        )
        users = {r["id"]: r for r in await cursor.fetchall()}
        for uid in order:
            u = users.get(uid)
            if not u:
                continue
            st = stats.get(uid, {"potd_wins": 0, "games_played": 0, "goals": 0})
            players.append({
                "user_id": uid,
                "name": u["name"],
                "display_name": u["display_name"] or "",
                "sports": [s for s in (u["sports"] or "").split(",") if s],
                "age": age_from_dob(u["date_of_birth"]),
                "profile_pic": u["profile_pic"] or "",
                **st,
            })

    return {"ground": display_name, "games": games_info, "players": players}


# --- Moderator-Location Assignments ---

@router.get("/moderator-assignments")
async def list_moderator_assignments(
    location: Optional[str] = None,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    await require_admin(user_id, db)
    if location:
        cursor = await db.execute(
            """SELECT ml.*, u.name as user_name, u.phone as user_phone
               FROM moderator_locations ml JOIN users u ON ml.user_id = u.id
               WHERE ml.location = ? ORDER BY u.name""",
            (location,)
        )
    else:
        cursor = await db.execute(
            """SELECT ml.*, u.name as user_name, u.phone as user_phone
               FROM moderator_locations ml JOIN users u ON ml.user_id = u.id
               ORDER BY ml.location, u.name"""
        )
    rows = await cursor.fetchall()
    results = []
    for r in rows:
        sport_type = ""
        try:
            sport_type = r["sport_type"] or ""
        except Exception:
            pass
        results.append({
            "id": r["id"],
            "user_id": r["user_id"],
            "user_name": r["user_name"],
            "user_phone": r["user_phone"],
            "location": r["location"],
            "ground_name": r["ground_name"],
            "sport_type": sport_type,
        })
    return results


@router.post("/moderator-assignments")
async def assign_moderator_location(
    req: AssignModeratorLocationRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    await require_admin(user_id, db)

    # Auto-grant moderator role if user doesn't already have it
    await db.execute(
        "INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'moderator')",
        (req.user_id,)
    )
    await db.commit()

    try:
        await db.execute(
            "INSERT INTO moderator_locations (user_id, location, ground_name, sport_type) VALUES (?, ?, ?, ?)",
            (req.user_id, req.location, req.ground_name, req.sport_type)
        )
        await db.commit()
        return {"message": "Moderator assigned to location"}
    except Exception:
        raise HTTPException(status_code=400, detail="Assignment already exists")


@router.delete("/moderator-assignments/{assignment_id}")
async def remove_moderator_assignment(
    assignment_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    await require_admin(user_id, db)
    await db.execute("DELETE FROM moderator_locations WHERE id = ?", (assignment_id,))
    await db.commit()
    return {"message": "Assignment removed"}


# --- Ground Management Assignments ---

@router.get("/ground-management-assignments")
async def list_ground_management_assignments(
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """List ground management assignments. Admin sees all, ground_management role sees their own."""
    cursor = await db.execute("SELECT role FROM user_roles WHERE user_id = ? AND role = 'admin'", (user_id,))
    is_admin = await cursor.fetchone() is not None

    if is_admin:
        cursor = await db.execute(
            """SELECT gma.id, gma.user_id, gma.ground_id, gma.created_at,
                      u.name as user_name, u.first_name, u.phone as user_phone,
                      g.name as ground_name, g.location
               FROM ground_management_assignments gma
               JOIN users u ON gma.user_id = u.id
               JOIN grounds g ON gma.ground_id = g.id
               ORDER BY g.location, g.name, u.name"""
        )
    else:
        cursor = await db.execute(
            """SELECT gma.id, gma.user_id, gma.ground_id, gma.created_at,
                      u.name as user_name, u.first_name, u.phone as user_phone,
                      g.name as ground_name, g.location
               FROM ground_management_assignments gma
               JOIN users u ON gma.user_id = u.id
               JOIN grounds g ON gma.ground_id = g.id
               WHERE gma.user_id = ?
               ORDER BY g.location, g.name""",
            (user_id,)
        )
    rows = await cursor.fetchall()
    return [
        {
            "id": r["id"],
            "user_id": r["user_id"],
            "user_name": r["user_name"],
            "user_phone": r["user_phone"],
            "ground_id": r["ground_id"],
            "ground_name": r["ground_name"],
            "location": r["location"],
            "display_name": f"{r['location']} - {r['ground_name']}",
            "created_at": r["created_at"],
        }
        for r in rows
    ]


@router.post("/ground-management-assignments")
async def assign_ground_management(
    req: AssignGroundManagementRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    await require_admin(user_id, db)

    # Verify ground exists
    cursor = await db.execute("SELECT id FROM grounds WHERE id = ?", (req.ground_id,))
    if not await cursor.fetchone():
        raise HTTPException(status_code=404, detail="Ground not found")

    # Verify target user exists
    cursor = await db.execute("SELECT id FROM users WHERE id = ?", (req.user_id,))
    if not await cursor.fetchone():
        raise HTTPException(status_code=404, detail="User not found")

    # Auto-grant ground_management role if user doesn't already have it
    await db.execute(
        "INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'ground_management')",
        (req.user_id,)
    )

    try:
        await db.execute(
            "INSERT INTO ground_management_assignments (user_id, ground_id, assigned_by) VALUES (?, ?, ?)",
            (req.user_id, req.ground_id, user_id)
        )
        await db.commit()
        return {"message": "Ground management assigned"}
    except Exception:
        raise HTTPException(status_code=400, detail="Assignment already exists")


@router.delete("/ground-management-assignments/{assignment_id}")
async def remove_ground_management_assignment(
    assignment_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    await require_admin(user_id, db)
    await db.execute("DELETE FROM ground_management_assignments WHERE id = ?", (assignment_id,))
    await db.commit()
    return {"message": "Assignment removed"}


# --- Ground Schedule / Gantt Chart Data ---

@router.get("/grounds/{ground_id}/schedule")
async def get_ground_schedule(
    ground_id: int,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Get schedule data for a ground (for Gantt chart view).
    Accessible by admin and ground_management users assigned to this ground.
    Returns games within the date range with status, timing, and details.
    """
    # Check access: admin or ground_management for this ground
    cursor = await db.execute("SELECT role FROM user_roles WHERE user_id = ? AND role = 'admin'", (user_id,))
    is_admin = await cursor.fetchone() is not None

    if not is_admin:
        cursor = await db.execute(
            "SELECT role FROM user_roles WHERE user_id = ? AND role = 'ground_management'", (user_id,)
        )
        is_gm = await cursor.fetchone() is not None
        if not is_gm:
            raise HTTPException(status_code=403, detail="Ground Management or Admin access required")

        # Check if assigned to this ground
        cursor = await db.execute(
            "SELECT id FROM ground_management_assignments WHERE user_id = ? AND ground_id = ?",
            (user_id, ground_id)
        )
        if not await cursor.fetchone():
            raise HTTPException(status_code=403, detail="Not assigned to this ground")

    # Get ground info
    cursor = await db.execute("SELECT * FROM grounds WHERE id = ?", (ground_id,))
    ground = await cursor.fetchone()
    if not ground:
        raise HTTPException(status_code=404, detail="Ground not found")

    display_name = f"{ground['location']} - {ground['name']}"

    # Default date range: last 30 days to next 30 days
    if not start_date:
        start_date = (datetime.now() - timedelta(days=30)).strftime("%Y-%m-%d")
    if not end_date:
        end_date = (datetime.now() + timedelta(days=30)).strftime("%Y-%m-%d")

    # Fetch games for this ground in date range
    cursor = await db.execute(
        """SELECT g.*, u.name as creator_name, u.phone as creator_phone
           FROM games g
           LEFT JOIN users u ON g.created_by = u.id
           WHERE (g.ground_name = ? OR g.ground_name = ?)
             AND g.game_date >= ? AND g.game_date <= ?
           ORDER BY g.game_date, g.game_time""",
        (display_name, ground["name"], start_date, end_date)
    )
    game_rows = await cursor.fetchall()

    schedule = []
    for g in game_rows:
        # Get player count
        p_cursor = await db.execute(
            "SELECT COUNT(*) as cnt FROM game_players WHERE game_id = ? AND status = 'selected'",
            (g["id"],)
        )
        player_count = (await p_cursor.fetchone())["cnt"]

        # Get moderators for this ground
        mod_cursor = await db.execute(
            """SELECT u.name, u.phone FROM moderator_locations ml
               JOIN users u ON ml.user_id = u.id
               WHERE ml.location = ? AND (ml.ground_name = ? OR ml.ground_name = '')""",
            (ground["location"], ground["name"])
        )
        moderators = [{"name": m["name"], "phone": m["phone"]} for m in await mod_cursor.fetchall()]

        # Calculate end time
        duration = 90
        try:
            duration = g["duration_minutes"] or 90
        except Exception:
            pass

        schedule.append({
            "game_id": g["id"],
            "title": g["title"] or "Regular Game",
            "sport_type": g["sport_type"],
            "status": g["status"],
            "game_date": g["game_date"],
            "game_time": g["game_time"],
            "duration_minutes": duration,
            "max_players": g["max_players"],
            "current_players": player_count,
            "cost_per_person": g["cost_per_person"],
            "created_by": g["creator_name"],
            "creator_phone": g["creator_phone"],
            "created_by_id": g["created_by"],
            "allotment_id": g["allotment_id"],
            "pitch_format": g["pitch_format"] or "",
            "pitch_number": g["pitch_number"] or 0,
            "moderators": moderators,
        })

    cursor = await db.execute(
        """SELECT a.*, u.name AS mod_name, mg.name AS group_name FROM ground_allotments a
           LEFT JOIN users u ON u.id = a.moderator_user_id
           LEFT JOIN moderator_groups mg ON mg.id = a.moderator_group_id
           WHERE a.ground_id = ? AND a.status = 'confirmed' AND a.allot_date >= ? AND a.allot_date <= ?
           ORDER BY a.allot_date, a.start_time""",
        (ground_id, start_date, end_date)
    )
    allotments = [{
        "id": a["id"],
        "date": a["allot_date"],
        "start_time": a["start_time"],
        "duration_minutes": a["duration_minutes"],
        "sport_type": a["sport_type"],
        "pitch_format": a["pitch_format"],
        "pitch_number": a["pitch_number"],
        "holder": a["group_name"] or a["mod_name"] or "",
        "rent": a["rent"],
        "rent_paid": bool(a["rent_paid"]),
    } for a in await cursor.fetchall()]

    return {
        "ground_id": ground_id,
        "ground_name": display_name,
        "location": ground["location"],
        "start_date": start_date,
        "end_date": end_date,
        "schedule": schedule,
        "allotments": allotments,
    }


# --- My Managed Grounds (for ground_management role) ---

@router.get("/my-managed-grounds")
async def my_managed_grounds(
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Get grounds assigned to the current user for ground management."""
    cursor = await db.execute(
        """SELECT g.id, g.name, g.location, gma.created_at as assigned_at
           FROM ground_management_assignments gma
           JOIN grounds g ON gma.ground_id = g.id
           WHERE gma.user_id = ?
           ORDER BY g.location, g.name""",
        (user_id,)
    )
    rows = await cursor.fetchall()
    return [
        {
            "id": r["id"],
            "name": r["name"],
            "location": r["location"],
            "display_name": f"{r['location']} - {r['name']}",
            "assigned_at": r["assigned_at"],
        }
        for r in rows
    ]


# --- Ground Join Requests ---

async def join_open_ground(db: aiosqlite.Connection, user_id: int, ground: aiosqlite.Row) -> bool:
    """Add the user to a ground that anyone may join and tell its moderators. Caller commits."""
    if not ground or not ground["open_join"]:
        return False
    if await (await db.execute("SELECT 1 FROM ground_members WHERE user_id = ? AND ground_id = ?",
                               (user_id, ground["id"]))).fetchone():
        return False
    if await (await db.execute("SELECT 1 FROM blocked_ground_users WHERE user_id = ? AND ground_id = ?",
                               (user_id, ground["id"]))).fetchone():
        return False
    await db.execute(
        "INSERT INTO ground_members (user_id, ground_id, role, max_nominations, added_by) VALUES (?, ?, 'user', 0, ?)",
        (user_id, ground["id"], user_id))
    await db.execute(
        """INSERT INTO ground_join_requests (user_id, ground_id, status, reviewed_at) VALUES (?, ?, 'approved', CURRENT_TIMESTAMP)
           ON CONFLICT(user_id, ground_id) DO UPDATE SET status = 'approved', reviewed_at = CURRENT_TIMESTAMP""",
        (user_id, ground["id"]))
    user_row = await (await db.execute("SELECT name FROM users WHERE id = ?", (user_id,))).fetchone()
    user_name = user_row["name"] if user_row else "A new player"
    mods = await (await db.execute(
        """SELECT user_id FROM moderator_locations WHERE location = ? AND (ground_name = ? OR ground_name = '')
           UNION SELECT user_id FROM ground_admin_assignments WHERE ground_id = ?""",
        (ground["location"], ground["name"], ground["id"]))).fetchall()
    for m in mods:
        if m["user_id"] != user_id:
            await db.execute("INSERT INTO notifications (user_id, type, message) VALUES (?, 'join_request', ?)",
                             (m["user_id"], f"{user_name} joined {ground['location']} - {ground['name']}"))
    return True


async def join_open_ground_by_name(db: aiosqlite.Connection, user_id: int, ground_name: str) -> bool:
    parts = (ground_name or "").split(" - ")
    if len(parts) == 2:
        ground = await (await db.execute("SELECT * FROM grounds WHERE location = ? AND name = ?",
                                         (parts[0].strip(), parts[1].strip()))).fetchone()
    else:
        ground = await (await db.execute("SELECT * FROM grounds WHERE name = ?", (ground_name,))).fetchone()
    return await join_open_ground(db, user_id, ground)


@router.post("/grounds/{ground_id}/join-request")
async def request_join_ground(
    ground_id: int,
    req: JoinGroundRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """User requests to join a ground. Moderator/Admin approves later."""
    # Check ground exists
    cursor = await db.execute("SELECT * FROM grounds WHERE id = ?", (ground_id,))
    ground = await cursor.fetchone()
    if not ground:
        raise HTTPException(status_code=404, detail="Ground not found")
    if ground["open_join"]:
        if not await join_open_ground(db, user_id, ground):
            raise HTTPException(status_code=400, detail="You are already a member of this ground")
        await db.commit()
        return {"message": "You have joined this ground", "joined": True}

    # Check if already requested
    cursor = await db.execute(
        "SELECT id, status FROM ground_join_requests WHERE user_id = ? AND ground_id = ?",
        (user_id, ground_id)
    )
    existing = await cursor.fetchone()
    if existing:
        if existing["status"] == "approved":
            raise HTTPException(status_code=400, detail="You are already a member of this ground")
        if existing["status"] == "pending":
            raise HTTPException(status_code=400, detail="You already have a pending request for this ground")
        # If rejected, allow re-request by updating
        await db.execute(
            "UPDATE ground_join_requests SET status = 'pending', sports = ?, message = ?, created_at = CURRENT_TIMESTAMP WHERE id = ?",
            (req.sports, req.message, existing["id"])
        )
        await db.commit()
    else:
        await db.execute(
            "INSERT INTO ground_join_requests (user_id, ground_id, sports, message) VALUES (?, ?, ?, ?)",
            (user_id, ground_id, req.sports, req.message)
        )
        await db.commit()

    # Notify moderators of this ground
    display_name = f"{ground['location']} - {ground['name']}"
    mod_cursor = await db.execute(
        "SELECT user_id FROM moderator_locations WHERE location = ? AND (ground_name = ? OR ground_name = '')",
        (ground["location"], ground["name"])
    )
    mod_rows = await mod_cursor.fetchall()
    user_cursor = await db.execute("SELECT name FROM users WHERE id = ?", (user_id,))
    user_row = await user_cursor.fetchone()
    user_name = user_row["name"] if user_row else "A user"
    for mod in mod_rows:
        await db.execute(
            "INSERT INTO notifications (user_id, type, message) VALUES (?, 'join_request', ?)",
            (mod["user_id"], f"{user_name} wants to join {display_name}")
        )
    await db.commit()

    return {"message": "Join request submitted successfully"}


@router.get("/grounds/{ground_id}/join-requests")
async def list_join_requests(
    ground_id: int,
    status_filter: Optional[str] = None,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Moderator/Admin lists join requests for a ground."""
    await require_admin_or_moderator(user_id, db)

    query = """SELECT jr.*, u.name as user_name, u.phone as user_phone, u.sports as user_sports
               FROM ground_join_requests jr
               JOIN users u ON jr.user_id = u.id
               WHERE jr.ground_id = ?"""
    params: list = [ground_id]
    if status_filter:
        query += " AND jr.status = ?"
        params.append(status_filter)
    query += " ORDER BY jr.created_at DESC"

    cursor = await db.execute(query, params)
    rows = await cursor.fetchall()
    return [
        {
            "id": r["id"],
            "user_id": r["user_id"],
            "user_name": r["user_name"],
            "user_phone": r["user_phone"],
            "user_sports": r["user_sports"],
            "ground_id": r["ground_id"],
            "sports": r["sports"],
            "message": r["message"],
            "status": r["status"],
            "assigned_role": r["assigned_role"],
            "created_at": r["created_at"],
        }
        for r in rows
    ]


@router.post("/grounds/{ground_id}/join-request/{request_id}/approve")
async def approve_join_request(
    ground_id: int,
    request_id: int,
    req: ReviewJoinRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Moderator/Admin approves a join request and assigns Normal or ReadOnly role."""
    await require_admin_or_moderator(user_id, db)

    cursor = await db.execute(
        "SELECT * FROM ground_join_requests WHERE id = ? AND ground_id = ?",
        (request_id, ground_id)
    )
    join_req = await cursor.fetchone()
    if not join_req:
        raise HTTPException(status_code=404, detail="Join request not found")
    if join_req["status"] != "pending":
        raise HTTPException(status_code=400, detail="Request already processed")

    assigned_role = req.assigned_role if req.assigned_role in ("user", "readonly") else "user"

    await db.execute(
        """UPDATE ground_join_requests SET status = 'approved', assigned_role = ?,
           reviewed_by = ?, reviewed_at = ? WHERE id = ?""",
        (assigned_role, user_id, datetime.now(timezone.utc).isoformat(), request_id)
    )

    max_noms = max(0, req.max_nominations)

    # Add to ground_members
    await db.execute(
        "INSERT OR IGNORE INTO ground_members (user_id, ground_id, role, max_nominations, added_by) VALUES (?, ?, ?, ?, ?)",
        (join_req["user_id"], ground_id, assigned_role, max_noms, user_id)
    )
    # Update max_nominations if member already exists
    await db.execute(
        "UPDATE ground_members SET max_nominations = ?, role = ? WHERE user_id = ? AND ground_id = ?",
        (max_noms, assigned_role, join_req["user_id"], ground_id)
    )

    # If readonly, add readonly role to user_roles
    if assigned_role == "readonly":
        await db.execute(
            "INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'readonly')",
            (join_req["user_id"],)
        )

    await db.commit()

    # Notify the user
    cursor = await db.execute("SELECT * FROM grounds WHERE id = ?", (ground_id,))
    ground = await cursor.fetchone()
    display_name = f"{ground['location']} - {ground['name']}" if ground else "a ground"
    role_text = "Normal User" if assigned_role == "user" else "Read-Only User"
    await db.execute(
        "INSERT INTO notifications (user_id, type, message) VALUES (?, 'join_approved', ?)",
        (join_req["user_id"], f"Your request to join {display_name} was approved as {role_text}")
    )
    await db.commit()

    return {"message": f"Join request approved as {role_text}"}


@router.post("/grounds/{ground_id}/join-request/{request_id}/reject")
async def reject_join_request(
    ground_id: int,
    request_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Moderator/Admin rejects a join request."""
    await require_admin_or_moderator(user_id, db)

    cursor = await db.execute(
        "SELECT * FROM ground_join_requests WHERE id = ? AND ground_id = ?",
        (request_id, ground_id)
    )
    join_req = await cursor.fetchone()
    if not join_req:
        raise HTTPException(status_code=404, detail="Join request not found")
    if join_req["status"] != "pending":
        raise HTTPException(status_code=400, detail="Request already processed")

    await db.execute(
        """UPDATE ground_join_requests SET status = 'rejected',
           reviewed_by = ?, reviewed_at = ? WHERE id = ?""",
        (user_id, datetime.now(timezone.utc).isoformat(), request_id)
    )
    await db.commit()

    # Notify the user
    cursor = await db.execute("SELECT * FROM grounds WHERE id = ?", (ground_id,))
    ground = await cursor.fetchone()
    display_name = f"{ground['location']} - {ground['name']}" if ground else "a ground"
    await db.execute(
        "INSERT INTO notifications (user_id, type, message) VALUES (?, 'join_rejected', ?)",
        (join_req["user_id"], f"Your request to join {display_name} was declined")
    )
    await db.commit()

    return {"message": "Join request rejected"}


@router.get("/users-by-location")
async def users_by_location(
    location: str,
    search: Optional[str] = None,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Browse users that have a specific location in their locations list. Used for moderator selection."""
    # Allow admin, ground_management, or moderator to browse users
    cursor_role = await db.execute(
        "SELECT role FROM user_roles WHERE user_id = ? AND role IN ('admin', 'ground_management', 'moderator')", (user_id,)
    )
    if not await cursor_role.fetchone():
        raise HTTPException(status_code=403, detail="Admin, Ground Management, or Moderator access required")
    # Everyone tied to the location: listed it in their profile, belong to / manage / moderate one of
    # its grounds, or have played a game there.
    query = """SELECT u.id, u.name, u.first_name, u.last_name, u.phone, u.email
               FROM users u
               WHERE (',' || u.locations || ',' LIKE '%,' || ? || ',%' OR u.locations = ?
                  OR u.id IN (SELECT gm.user_id FROM ground_members gm JOIN grounds g ON g.id = gm.ground_id WHERE g.location = ?)
                  OR u.id IN (SELECT ga.user_id FROM ground_management_assignments ga JOIN grounds g ON g.id = ga.ground_id WHERE g.location = ?)
                  OR u.id IN (SELECT ml.user_id FROM moderator_locations ml WHERE ml.location = ?)
                  OR u.id IN (SELECT gp.user_id FROM game_players gp JOIN games ga ON ga.id = gp.game_id
                              WHERE ga.ground_name LIKE ? ESCAPE '\\'
                                 OR ga.ground_name IN (SELECT g.name FROM grounds g WHERE g.location = ?)))"""
    esc_loc = location.replace('%', '\\%').replace('_', '\\_')
    params: list = [location, location, location, location, location, f"{esc_loc} - %", location]
    if search:
        escaped = search.replace('%', '\\%').replace('_', '\\_')
        query += (" AND (u.name LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\' OR u.first_name LIKE ? ESCAPE '\\'"
                  " OR u.last_name LIKE ? ESCAPE '\\' OR u.phone LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')")
        params.extend([f"%{escaped}%"] * 6)
    query += " ORDER BY u.name LIMIT 50"
    cursor = await db.execute(query, params)
    rows = await cursor.fetchall()
    return [
        {
            "id": r["id"],
            "name": r["name"],
            "first_name": r["first_name"],
            "last_name": r["last_name"],
            "phone": r["phone"],
            "email": r["email"] or "",
        }
        for r in rows
    ]


@router.get("/grounds/{ground_id}/members")
async def list_ground_members(
    ground_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """List members of a ground. Phones are masked unless the requester runs this ground."""
    from .auth_router import mask_phone
    from ..database import get_app_setting
    is_admin = await (await db.execute(
        "SELECT 1 FROM user_roles WHERE user_id = ? AND role = 'admin'", (user_id,))).fetchone()
    is_ground_admin = await (await db.execute(
        "SELECT 1 FROM ground_admin_assignments WHERE user_id = ? AND ground_id = ?", (user_id, ground_id))).fetchone()
    full_phones = bool(is_admin or is_ground_admin or await _is_moderator_for_ground(user_id, ground_id, db)
                       or "phone_visible" in await get_app_setting(db, 'player_name_display', 'first_phone_masked'))
    cursor = await db.execute(
        """SELECT gm.*, u.name as user_name, u.phone as user_phone
           FROM ground_members gm
           JOIN users u ON gm.user_id = u.id
           WHERE gm.ground_id = ?
           ORDER BY u.name""",
        (ground_id,)
    )
    rows = await cursor.fetchall()
    results = []
    for r in rows:
        max_noms = 0
        try:
            max_noms = r["max_nominations"] or 0
        except Exception:
            pass
        results.append({
            "id": r["id"],
            "user_id": r["user_id"],
            "user_name": r["user_name"],
            "user_phone": r["user_phone"] if full_phones else mask_phone(r["user_phone"] or ""),
            "role": r["role"],
            "max_nominations": max_noms,
        })
    return results


async def _is_moderator_for_ground(user_id: int, ground_id: int, db: aiosqlite.Connection) -> bool:
    """Check if user is a moderator for the given ground."""
    cursor = await db.execute("SELECT * FROM grounds WHERE id = ?", (ground_id,))
    ground = await cursor.fetchone()
    if not ground:
        return False
    mod_cursor = await db.execute(
        "SELECT 1 FROM moderator_locations WHERE user_id = ? AND location = ? AND (ground_name = ? OR ground_name = '')",
        (user_id, ground["location"], ground["name"])
    )
    return await mod_cursor.fetchone() is not None


@router.get("/grounds/{ground_id}/moderators")
async def list_ground_moderators(
    ground_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """List moderators for a specific ground. Accessible by admin, ground mgmt, or moderator of that ground."""
    is_admin_check = await db.execute(
        "SELECT 1 FROM user_roles WHERE user_id = ? AND role IN ('admin', 'ground_management')", (user_id,)
    )
    is_admin_or_gm = await is_admin_check.fetchone() is not None
    is_mod = await _is_moderator_for_ground(user_id, ground_id, db)
    if not is_admin_or_gm and not is_mod:
        raise HTTPException(status_code=403, detail="Access denied")

    cursor = await db.execute("SELECT * FROM grounds WHERE id = ?", (ground_id,))
    ground = await cursor.fetchone()
    if not ground:
        raise HTTPException(status_code=404, detail="Ground not found")

    missing = await (await db.execute(
        """SELECT DISTINCT m.user_id FROM moderator_group_members m
           JOIN moderator_groups mg ON mg.id = m.group_id
           JOIN users u ON u.id = m.user_id AND u.deleted_at IS NULL
           WHERE mg.ground_id = ? AND NOT EXISTS (
               SELECT 1 FROM moderator_locations ml
               WHERE ml.user_id = m.user_id AND ml.location = ? AND (ml.ground_name = ? OR ml.ground_name = ''))""",
        (ground_id, ground["location"], ground["name"])
    )).fetchall()
    for m in missing:
        await db.execute("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'moderator')", (m["user_id"],))
        await db.execute(
            "INSERT OR IGNORE INTO moderator_locations (user_id, location, ground_name, sport_type) VALUES (?, ?, ?, '')",
            (m["user_id"], ground["location"], ground["name"])
        )
    if missing:
        await db.commit()

    mod_cursor = await db.execute(
        """SELECT ml.id, ml.user_id, ml.sport_type, u.name as user_name, u.phone as user_phone, u.email as user_email
           FROM moderator_locations ml JOIN users u ON ml.user_id = u.id
           WHERE ml.location = ? AND (ml.ground_name = ? OR ml.ground_name = '')
           ORDER BY u.name""",
        (ground["location"], ground["name"])
    )
    rows = await mod_cursor.fetchall()
    today = datetime.now().strftime("%Y-%m-%d")
    weekday_names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

    async def _days(where: str, params: tuple) -> list[str]:
        cur = await db.execute(
            f"""SELECT DISTINCT allot_date FROM ground_allotments
                WHERE ground_id = ? AND status = 'confirmed' AND allot_date >= ? AND ({where})""",
            (ground_id, today, *params)
        )
        found = {datetime.strptime(r["allot_date"], "%Y-%m-%d").weekday() for r in await cur.fetchall()}
        return [weekday_names[d] for d in sorted(found)]

    parents = await group_parents(db)
    group_names = {g["id"]: g["name"] for g in await (await db.execute(
        "SELECT id, name FROM moderator_groups WHERE ground_id = ?", (ground_id,)
    )).fetchall()}

    def _path(gid: int) -> str:
        return " › ".join(group_names.get(a, "") for a in [*reversed(group_ancestors(gid, parents)), gid])

    async def _group_days(gid: int) -> list[str]:
        ids = [gid, *group_ancestors(gid, parents)]
        return await _days(f"moderator_group_id IN ({','.join('?' * len(ids))})", tuple(ids))

    result = []
    for r in rows:
        group_rows = await (await db.execute(
            """SELECT mg.id, mg.name FROM moderator_group_members m JOIN moderator_groups mg ON mg.id = m.group_id
               WHERE m.user_id = ? AND mg.ground_id = ? ORDER BY mg.name COLLATE NOCASE""",
            (r["user_id"], ground_id)
        )).fetchall()
        groups = [{"id": g["id"], "name": _path(g["id"]), "days": await _group_days(g["id"])} for g in group_rows]
        group_ids = sorted({x for g in group_rows for x in [g["id"], *group_ancestors(g["id"], parents)]})
        marks = ",".join("?" * len(group_ids))
        where = f"moderator_user_id = ? OR moderator_group_id IN ({marks})" if group_ids else "moderator_user_id = ?"
        result.append({
            "id": r["id"],
            "user_id": r["user_id"],
            "user_name": r["user_name"],
            "user_phone": r["user_phone"],
            "user_email": r["user_email"] or "",
            "sport_type": r["sport_type"] or "All Sports",
            "groups": groups,
            "days": await _days(where, (r["user_id"], *group_ids)),
        })
    return result


class GroundModeratorRequest(BaseModel):
    user_id: int
    sport_type: str = ""


@router.post("/grounds/{ground_id}/moderators")
async def add_ground_moderator(
    ground_id: int,
    req: GroundModeratorRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Add a moderator to a ground. Allowed for admin, ground mgmt, or existing moderator of that ground."""
    is_admin_check = await db.execute(
        "SELECT 1 FROM user_roles WHERE user_id = ? AND role IN ('admin', 'ground_management')", (user_id,)
    )
    is_admin_or_gm = await is_admin_check.fetchone() is not None
    is_mod = await _is_moderator_for_ground(user_id, ground_id, db)
    if not is_admin_or_gm and not is_mod:
        raise HTTPException(status_code=403, detail="Only admin, ground management, or moderators of this ground can add moderators")

    cursor = await db.execute("SELECT * FROM grounds WHERE id = ?", (ground_id,))
    ground = await cursor.fetchone()
    if not ground:
        raise HTTPException(status_code=404, detail="Ground not found")

    # Auto-grant moderator role
    await db.execute(
        "INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'moderator')",
        (req.user_id,)
    )
    try:
        await db.execute(
            "INSERT INTO moderator_locations (user_id, location, ground_name, sport_type) VALUES (?, ?, ?, ?)",
            (req.user_id, ground["location"], ground["name"], req.sport_type)
        )
        await db.commit()
    except Exception:
        raise HTTPException(status_code=400, detail="User is already a moderator for this ground")

    return {"message": "Moderator added to ground"}


@router.delete("/grounds/{ground_id}/moderators/{assignment_id}")
async def remove_ground_moderator(
    ground_id: int,
    assignment_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Remove a moderator from a ground. Allowed for admin, ground mgmt, or existing moderator of that ground."""
    is_admin_check = await db.execute(
        "SELECT 1 FROM user_roles WHERE user_id = ? AND role IN ('admin', 'ground_management')", (user_id,)
    )
    is_admin_or_gm = await is_admin_check.fetchone() is not None
    is_mod = await _is_moderator_for_ground(user_id, ground_id, db)
    if not is_admin_or_gm and not is_mod:
        raise HTTPException(status_code=403, detail="Only admin, ground management, or moderators of this ground can remove moderators")

    cursor = await db.execute("SELECT * FROM grounds WHERE id = ?", (ground_id,))
    ground = await cursor.fetchone()
    if not ground:
        raise HTTPException(status_code=404, detail="Ground not found")

    # Ensure at least 1 moderator remains
    count_cursor = await db.execute(
        "SELECT COUNT(*) as cnt FROM moderator_locations WHERE location = ? AND (ground_name = ? OR ground_name = '')",
        (ground["location"], ground["name"])
    )
    count_row = await count_cursor.fetchone()
    if count_row["cnt"] <= 1:
        raise HTTPException(status_code=400, detail="Cannot remove the last moderator. At least one moderator is required.")

    # Don't allow moderator to remove themselves (they can't un-assign themselves)
    check_cursor = await db.execute("SELECT user_id FROM moderator_locations WHERE id = ?", (assignment_id,))
    assignment = await check_cursor.fetchone()
    if assignment and assignment["user_id"] == user_id and not is_admin_or_gm:
        raise HTTPException(status_code=400, detail="You cannot remove yourself as moderator. Ask another moderator or admin.")

    await db.execute("DELETE FROM moderator_locations WHERE id = ?", (assignment_id,))
    await db.commit()
    return {"message": "Moderator removed from ground"}


# --- Block / Unblock Users for a Ground (Moderator) ---


class BlockUserRequest(BaseModel):
    user_id: int
    reason: str = ""


@router.post("/grounds/{ground_id}/block-user")
async def block_user_for_ground(
    ground_id: int,
    req: BlockUserRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Moderator blocks a user from a specific ground."""
    is_admin_check = await db.execute(
        "SELECT 1 FROM user_roles WHERE user_id = ? AND role = 'admin'", (user_id,)
    )
    is_admin = await is_admin_check.fetchone() is not None
    is_mod = await _is_moderator_for_ground(user_id, ground_id, db)
    if not is_admin and not is_mod:
        raise HTTPException(status_code=403, detail="Only admin or moderators of this ground can block users")

    cursor = await db.execute("SELECT * FROM grounds WHERE id = ?", (ground_id,))
    if not await cursor.fetchone():
        raise HTTPException(status_code=404, detail="Ground not found")

    cursor = await db.execute("SELECT id FROM users WHERE id = ?", (req.user_id,))
    if not await cursor.fetchone():
        raise HTTPException(status_code=404, detail="User not found")

    # Cannot block yourself
    if req.user_id == user_id:
        raise HTTPException(status_code=400, detail="Cannot block yourself")

    # Cannot block another moderator of this ground (must remove as moderator first)
    target_is_mod = await _is_moderator_for_ground(req.user_id, ground_id, db)
    if target_is_mod:
        raise HTTPException(status_code=400, detail="Cannot block a moderator of this ground. Remove their moderator role first.")

    try:
        await db.execute(
            "INSERT INTO blocked_ground_users (user_id, ground_id, reason, blocked_by) VALUES (?, ?, ?, ?)",
            (req.user_id, ground_id, req.reason, user_id)
        )
        await db.commit()
    except Exception:
        raise HTTPException(status_code=400, detail="User is already blocked for this ground")

    return {"message": "User blocked for this ground"}


@router.post("/grounds/{ground_id}/unblock-user")
async def unblock_user_for_ground(
    ground_id: int,
    req: BlockUserRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Moderator unblocks a user for a specific ground."""
    is_admin_check = await db.execute(
        "SELECT 1 FROM user_roles WHERE user_id = ? AND role = 'admin'", (user_id,)
    )
    is_admin = await is_admin_check.fetchone() is not None
    is_mod = await _is_moderator_for_ground(user_id, ground_id, db)
    if not is_admin and not is_mod:
        raise HTTPException(status_code=403, detail="Only admin or moderators of this ground can unblock users")

    await db.execute(
        "DELETE FROM blocked_ground_users WHERE user_id = ? AND ground_id = ?",
        (req.user_id, ground_id)
    )
    await db.commit()
    return {"message": "User unblocked for this ground"}


@router.get("/grounds/{ground_id}/blocked-users")
async def list_blocked_users(
    ground_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """List blocked users for a ground. Accessible by admin, ground mgmt, or moderator."""
    is_admin_check = await db.execute(
        "SELECT 1 FROM user_roles WHERE user_id = ? AND role IN ('admin', 'ground_management')", (user_id,)
    )
    is_admin_or_gm = await is_admin_check.fetchone() is not None
    is_mod = await _is_moderator_for_ground(user_id, ground_id, db)
    if not is_admin_or_gm and not is_mod:
        raise HTTPException(status_code=403, detail="Access denied")

    cursor = await db.execute(
        """SELECT bgu.id, bgu.user_id, bgu.reason, bgu.created_at,
                  u.name as user_name, u.phone as user_phone, u.email as user_email, u.user_code,
                  b.name as blocked_by_name
           FROM blocked_ground_users bgu
           JOIN users u ON bgu.user_id = u.id
           LEFT JOIN users b ON bgu.blocked_by = b.id
           WHERE bgu.ground_id = ?
           ORDER BY bgu.created_at DESC""",
        (ground_id,)
    )
    rows = await cursor.fetchall()
    return [
        {
            "id": r["id"],
            "user_id": r["user_id"],
            "user_name": r["user_name"],
            "user_phone": r["user_phone"],
            "user_email": r["user_email"] or "",
            "user_code": r["user_code"] or "",
            "reason": r["reason"],
            "blocked_by_name": r["blocked_by_name"] or "",
            "created_at": r["created_at"],
        }
        for r in rows
    ]


# --- Ground Photos ---

async def _can_manage_ground_photos(user_id: int, ground_id: int, db: aiosqlite.Connection) -> bool:
    """Check if user is admin, ground manager, or moderator for this ground."""
    # Admin can always manage
    cursor = await db.execute("SELECT role FROM user_roles WHERE user_id = ? AND role = 'admin'", (user_id,))
    if await cursor.fetchone():
        return True
    # Ground management for this ground
    cursor = await db.execute(
        "SELECT 1 FROM ground_management_assignments WHERE user_id = ? AND ground_id = ?", (user_id, ground_id)
    )
    if await cursor.fetchone():
        return True
    # Moderator for this ground
    cursor = await db.execute("SELECT * FROM grounds WHERE id = ?", (ground_id,))
    ground = await cursor.fetchone()
    if ground:
        cursor = await db.execute(
            "SELECT 1 FROM moderator_locations WHERE user_id = ? AND location = ? AND (ground_name = ? OR ground_name = '')",
            (user_id, ground["location"], ground["name"])
        )
        if await cursor.fetchone():
            return True
    return False


@router.get("/grounds/{ground_id}/photos")
async def list_ground_photos(
    ground_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """List all photos for a ground. Any authenticated user can view."""
    cursor = await db.execute("SELECT * FROM grounds WHERE id = ?", (ground_id,))
    if not await cursor.fetchone():
        raise HTTPException(status_code=404, detail="Ground not found")
    cursor = await db.execute(
        """SELECT gp.id, gp.ground_id, gp.filename, gp.caption, gp.is_main, gp.uploaded_by, gp.created_at,
                  u.name as uploader_name
           FROM ground_photos gp
           LEFT JOIN users u ON gp.uploaded_by = u.id
           WHERE gp.ground_id = ?
           ORDER BY gp.is_main DESC, gp.created_at DESC""",
        (ground_id,)
    )
    rows = await cursor.fetchall()
    return [
        {
            "id": r["id"],
            "ground_id": r["ground_id"],
            "filename": r["filename"],
            "caption": r["caption"],
            "is_main": bool(r["is_main"]),
            "uploaded_by": r["uploaded_by"],
            "uploader_name": r["uploader_name"] or "",
            "created_at": r["created_at"],
        }
        for r in rows
    ]


@router.post("/grounds/{ground_id}/photos")
async def upload_ground_photo(
    ground_id: int,
    file: UploadFile = File(...),
    caption: str = "",
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Upload a photo for a ground. Only moderators, ground managers, or admins."""
    if not await _can_manage_ground_photos(user_id, ground_id, db):
        raise HTTPException(status_code=403, detail="Only moderators, ground managers, or admins can upload ground photos")

    if not file.content_type or not file.content_type.startswith("image/"):
        raise HTTPException(status_code=400, detail="Only image files are allowed")

    # Limit file size to 10MB using chunked reads
    max_size = 10 * 1024 * 1024
    chunks = []
    total = 0
    while chunk := await file.read(8192):
        total += len(chunk)
        if total > max_size:
            raise HTTPException(status_code=400, detail="File too large. Max 10MB.")
        chunks.append(chunk)
    contents = b"".join(chunks)

    ext = Path(file.filename or "photo.jpg").suffix or ".jpg"
    filename = f"ground_{ground_id}_{uuid.uuid4().hex[:8]}{ext}"
    file_path = UPLOAD_DIR / filename

    with open(file_path, "wb") as f:
        f.write(contents)

    # Check if this is the first photo — make it main by default
    cursor = await db.execute("SELECT COUNT(*) as cnt FROM ground_photos WHERE ground_id = ?", (ground_id,))
    count = (await cursor.fetchone())["cnt"]
    is_main = 1 if count == 0 else 0

    cursor = await db.execute(
        "INSERT INTO ground_photos (ground_id, filename, caption, is_main, uploaded_by) VALUES (?, ?, ?, ?, ?)",
        (ground_id, filename, caption, is_main, user_id)
    )
    await db.commit()

    return {
        "id": cursor.lastrowid,
        "filename": filename,
        "is_main": bool(is_main),
        "message": "Photo uploaded"
    }


@router.put("/grounds/{ground_id}/photos/{photo_id}/set-main")
async def set_main_ground_photo(
    ground_id: int,
    photo_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Set a photo as the main photo for a ground."""
    if not await _can_manage_ground_photos(user_id, ground_id, db):
        raise HTTPException(status_code=403, detail="Only moderators, ground managers, or admins can manage ground photos")

    cursor = await db.execute(
        "SELECT * FROM ground_photos WHERE id = ? AND ground_id = ?", (photo_id, ground_id)
    )
    if not await cursor.fetchone():
        raise HTTPException(status_code=404, detail="Photo not found")

    # Unset all main photos for this ground, then set the selected one
    await db.execute("UPDATE ground_photos SET is_main = 0 WHERE ground_id = ?", (ground_id,))
    await db.execute("UPDATE ground_photos SET is_main = 1 WHERE id = ?", (photo_id,))
    await db.commit()

    return {"message": "Main photo updated"}


@router.delete("/grounds/{ground_id}/photos/{photo_id}")
async def delete_ground_photo(
    ground_id: int,
    photo_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Delete a ground photo."""
    if not await _can_manage_ground_photos(user_id, ground_id, db):
        raise HTTPException(status_code=403, detail="Only moderators, ground managers, or admins can manage ground photos")

    cursor = await db.execute(
        "SELECT * FROM ground_photos WHERE id = ? AND ground_id = ?", (photo_id, ground_id)
    )
    photo = await cursor.fetchone()
    if not photo:
        raise HTTPException(status_code=404, detail="Photo not found")

    # Delete file from disk
    try:
        file_path = UPLOAD_DIR / photo["filename"]
        if file_path.exists():
            file_path.unlink()
    except Exception:
        pass

    was_main = photo["is_main"]
    await db.execute("DELETE FROM ground_photos WHERE id = ?", (photo_id,))

    # If deleted photo was main, promote the next photo
    if was_main:
        cursor = await db.execute(
            "SELECT id FROM ground_photos WHERE ground_id = ? ORDER BY created_at ASC LIMIT 1",
            (ground_id,)
        )
        next_photo = await cursor.fetchone()
        if next_photo:
            await db.execute("UPDATE ground_photos SET is_main = 1 WHERE id = ?", (next_photo["id"],))

    await db.commit()
    return {"message": "Photo deleted"}


@router.get("/grounds/photo/{filename}")
async def get_ground_photo(filename: str):
    """Serve a ground photo file."""
    safe_name = Path(filename).name
    file_path = UPLOAD_DIR / safe_name
    if not file_path.exists() or not file_path.is_relative_to(UPLOAD_DIR):
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(str(file_path))


@router.get("/grounds/{ground_id}/main-photo")
async def get_ground_main_photo(
    ground_id: int,
    db: aiosqlite.Connection = Depends(get_db)
):
    """Get the main photo filename for a ground (public, no auth required for display)."""
    cursor = await db.execute(
        "SELECT filename FROM ground_photos WHERE ground_id = ? AND is_main = 1 LIMIT 1",
        (ground_id,)
    )
    row = await cursor.fetchone()
    if row:
        return {"filename": row["filename"], "has_photo": True}
    return {"filename": "", "has_photo": False}


# --- Ground Details, Nearby & Owner Self-Registration ---

AMENITY_STATUSES = {"free", "paid", "rent", "buy", "rent_buy", "no"}
AMENITY_KEY_RE = re.compile(r"^[a-z0-9_]{1,40}$")
SHORT_MAPS_HOSTS = {"maps.app.goo.gl", "goo.gl", "g.co"}
COORD_PATTERNS = [
    re.compile(r"@(-?\d{1,3}\.\d+),\s*(-?\d{1,3}\.\d+)"),
    re.compile(r"!3d(-?\d{1,3}\.\d+)!4d(-?\d{1,3}\.\d+)"),
    re.compile(r"[?&](?:q|query|ll|destination|center)=(?:loc:)?(-?\d{1,3}\.\d+),\s*\+?(-?\d{1,3}\.\d+)"),
]


class GroundDetailsFields(BaseModel):
    address: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    maps_url: Optional[str] = None
    owner_name: Optional[str] = None
    owner_phone: Optional[str] = None
    owner_email: Optional[str] = None
    country_code: Optional[str] = None
    contact_public: Optional[bool] = None
    open_join: Optional[bool] = None
    opening_hours: Optional[str] = None
    price_info: Optional[str] = None
    description: Optional[str] = None
    sports: Optional[List[str]] = None
    amenities: Optional[dict] = None
    amenities_other: Optional[str] = None
    sport_details: Optional[dict] = None


class RegisterGroundRequest(GroundDetailsFields):
    name: str
    location: str


class RejectGroundRequest(BaseModel):
    reason: str = ""


class ApproveGroundRequest(BaseModel):
    manager_user_ids: Optional[List[int]] = None


def _coords_from_text(text: str) -> Optional[tuple[float, float]]:
    decoded = unquote(text)
    for pattern in COORD_PATTERNS:
        match = pattern.search(decoded)
        if match:
            lat, lng = float(match.group(1)), float(match.group(2))
            if -90 <= lat <= 90 and -180 <= lng <= 180:
                return lat, lng
    return None


async def _coords_from_maps_url(url: str) -> Optional[tuple[float, float]]:
    """Extract latitude/longitude from a Google Maps link, resolving short links."""
    coords = _coords_from_text(url)
    if coords:
        return coords
    host = (urlparse(url).hostname or "").lower()
    if host not in SHORT_MAPS_HOSTS:
        return None
    try:
        async with httpx.AsyncClient(timeout=6, follow_redirects=True) as client:
            res = await client.get(url)
        return _coords_from_text(str(res.url)) or _coords_from_text(res.text[:200000])
    except httpx.HTTPError:
        return None


class MapsResolveRequest(BaseModel):
    url: str


@router.post("/maps/resolve")
async def resolve_maps_url(req: MapsResolveRequest, user_id: int = Depends(get_current_user_id)):
    """Read the pin from a pasted Google Maps link so the form can show it before saving."""
    coords = await _coords_from_maps_url(req.url.strip()[:500])
    return {"latitude": coords[0] if coords else None, "longitude": coords[1] if coords else None}


def _distance_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlng = math.radians(lng2 - lng1)
    a = math.sin(dlat / 2) ** 2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlng / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def _clean_amenities(raw: dict) -> dict:
    cleaned: dict = {}
    for key, value in raw.items():
        if not isinstance(key, str) or not AMENITY_KEY_RE.match(key) or not isinstance(value, dict):
            continue
        status = value.get("status")
        if status not in AMENITY_STATUSES:
            continue
        price = str(value.get("price") or "")[:40]
        cleaned[key] = {"status": status, "price": price}
    return cleaned


SPORT_TEXT_LIMITS = {
    "timing": 200, "price": 200, "surface": 40, "size": 100,
    "contact_name": 100, "contact_phone": 30, "notes": 500,
}
PITCH_FORMAT_RE = re.compile(r"^[A-Za-z0-9 \-+/]{1,30}$")


def _clean_pitches(raw) -> list[dict]:
    pitches: list[dict] = []
    seen: set[str] = set()
    if not isinstance(raw, list):
        return pitches
    for p in raw[:10]:
        if not isinstance(p, dict):
            continue
        fmt = str(p.get("format") or "").strip()
        try:
            count = int(p.get("count") or 0)
        except (TypeError, ValueError):
            continue
        if not PITCH_FORMAT_RE.match(fmt) or not 1 <= count <= 20 or fmt.lower() in seen:
            continue
        seen.add(fmt.lower())
        pitches.append({"format": fmt, "count": count})
    return pitches


def _clean_sport_details(raw: dict) -> dict:
    cleaned: dict = {}
    for sport, value in raw.items():
        if not isinstance(sport, str) or not AMENITY_KEY_RE.match(sport) or not isinstance(value, dict):
            continue
        entry = {field: str(value.get(field) or "").strip()[:limit] for field, limit in SPORT_TEXT_LIMITS.items()}
        items = value.get("items")
        entry["items"] = _clean_amenities(items) if isinstance(items, dict) else {}
        entry["pitches"] = _clean_pitches(value.get("pitches"))
        cleaned[sport] = entry
    return cleaned


def pitch_layouts(ground: aiosqlite.Row, sport: str) -> list[dict]:
    details = _parse_amenities(ground["sport_details"])
    entry = details.get((sport or "").lower())
    return entry.get("pitches", []) if isinstance(entry, dict) else []


def _parse_amenities(raw: Optional[str]) -> dict:
    try:
        data = json.loads(raw or "{}")
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


async def _apply_ground_details(db: aiosqlite.Connection, ground_id: int, req: GroundDetailsFields):
    updates: list[str] = []
    params: list = []
    text_limits = {
        "address": 300, "owner_name": 100, "owner_phone": 30, "owner_email": 120,
        "opening_hours": 200, "price_info": 200, "description": 1000, "amenities_other": 500,
    }
    for field, limit in text_limits.items():
        value = getattr(req, field)
        if value is not None:
            updates.append(f"{field} = ?")
            params.append(value.strip()[:limit])
    if req.country_code is not None:
        code = "".join(ch for ch in req.country_code if ch.isdigit())[:4]
        if code:
            updates.append("country_code = ?")
            params.append(code)
    if req.contact_public is not None:
        updates.append("contact_public = ?")
        params.append(1 if req.contact_public else 0)
    if req.open_join is not None:
        updates.append("open_join = ?")
        params.append(1 if req.open_join else 0)
    if req.sports is not None:
        updates.append("sports = ?")
        params.append(",".join(s.strip().lower() for s in req.sports if s.strip()))
    if req.amenities is not None:
        updates.append("amenities = ?")
        params.append(json.dumps(_clean_amenities(req.amenities)))
    if req.sport_details is not None:
        updates.append("sport_details = ?")
        params.append(json.dumps(_clean_sport_details(req.sport_details)))

    latitude, longitude = req.latitude, req.longitude
    if req.maps_url is not None:
        maps_url = req.maps_url.strip()[:500]
        updates.append("maps_url = ?")
        params.append(maps_url)
        if maps_url and (latitude is None or longitude is None):
            coords = await _coords_from_maps_url(maps_url)
            if coords:
                latitude, longitude = coords
    if latitude is not None and longitude is not None:
        if not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
            raise HTTPException(status_code=400, detail="Invalid latitude/longitude")
        updates.extend(["latitude = ?", "longitude = ?"])
        params.extend([latitude, longitude])

    if updates:
        params.append(ground_id)
        await db.execute(f"UPDATE grounds SET {', '.join(updates)} WHERE id = ?", params)
        await db.commit()


async def _ground_sport_types(db: aiosqlite.Connection, g: aiosqlite.Row) -> list[str]:
    sports = [s for s in (g["sports"] or "").split(",") if s]
    if sports:
        return sports
    cursor = await db.execute(
        "SELECT DISTINCT sport_type FROM games WHERE (ground_name = ? OR ground_name = ?) AND sport_type != ''",
        (f"{g['location']} - {g['name']}", g["name"])
    )
    for row in await cursor.fetchall():
        if row["sport_type"].lower() not in sports:
            sports.append(row["sport_type"].lower())
    return sports


async def _main_photo(db: aiosqlite.Connection, ground_id: int) -> str:
    cursor = await db.execute(
        "SELECT filename FROM ground_photos WHERE ground_id = ? AND is_main = 1 LIMIT 1", (ground_id,)
    )
    row = await cursor.fetchone()
    return row["filename"] if row else ""


async def _upcoming_games(db: aiosqlite.Connection, g: aiosqlite.Row, limit: int = 20) -> list[dict]:
    today = datetime.now().strftime("%Y-%m-%d")
    cursor = await db.execute(
        """SELECT ga.id, ga.title, ga.sport_type, ga.status, ga.game_date, ga.game_time, ga.duration_minutes,
                  ga.max_players, ga.cost_per_person, ga.pitch_format, ga.pitch_number, u.name AS creator_name, u.phone AS creator_phone,
                  (SELECT COUNT(*) FROM game_players gp WHERE gp.game_id = ga.id AND gp.status = 'selected') AS player_count
           FROM games ga LEFT JOIN users u ON ga.created_by = u.id
           WHERE (ga.ground_name = ? OR ga.ground_name = ?)
             AND ga.status NOT IN ('completed', 'cancelled')
             AND ga.game_date >= ?
           ORDER BY ga.game_date, ga.game_time
           LIMIT ?""",
        (f"{g['location']} - {g['name']}", g["name"], today, limit)
    )
    return [
        {
            "game_id": r["id"],
            "title": r["title"],
            "sport_type": r["sport_type"],
            "status": r["status"],
            "game_date": r["game_date"],
            "game_time": r["game_time"],
            "duration_minutes": r["duration_minutes"],
            "max_players": r["max_players"],
            "player_count": r["player_count"],
            "cost_per_person": r["cost_per_person"],
            "organiser_name": r["creator_name"] or "",
            "organiser_phone": r["creator_phone"] or "",
            "pitch_format": r["pitch_format"],
            "pitch_number": r["pitch_number"],
        }
        for r in await cursor.fetchall()
    ]


def _ground_summary(g: aiosqlite.Row, sport_types: list[str], main_photo: str) -> dict:
    return {
        "id": g["id"],
        "name": g["name"],
        "location": g["location"],
        "display_name": f"{g['location']} - {g['name']}",
        "address": g["address"],
        "latitude": g["latitude"],
        "longitude": g["longitude"],
        "maps_url": g["maps_url"],
        "sport_types": sport_types,
        "main_photo": main_photo,
        "is_approved": g["is_approved"],
        "country_code": (g["country_code"] if "country_code" in g.keys() else "") or "91",
    }


@router.get("/grounds/nearby")
async def nearby_grounds(
    lat: float,
    lng: float,
    radius_km: Optional[float] = None,
    sport: Optional[str] = None,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Approved grounds sorted by distance from (lat, lng). Grounds without a saved pin come last."""
    cursor = await db.execute("SELECT * FROM grounds WHERE is_approved = 1")
    results = []
    for g in await cursor.fetchall():
        distance = None
        if g["latitude"] is not None and g["longitude"] is not None:
            distance = round(_distance_km(lat, lng, g["latitude"], g["longitude"]), 1)
            if radius_km is not None and distance > radius_km:
                continue
        elif radius_km is not None:
            continue
        sport_types = await _ground_sport_types(db, g)
        if sport and sport.lower() not in sport_types:
            continue
        item = _ground_summary(g, sport_types, await _main_photo(db, g["id"]))
        item["distance_km"] = distance
        item["upcoming_games"] = len(await _upcoming_games(db, g, limit=50))
        results.append(item)
    results.sort(key=lambda x: (x["distance_km"] is None, x["distance_km"] or 0, x["display_name"]))
    return results


@router.get("/grounds/{ground_id}/details")
async def get_ground_details(
    ground_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Public ground page: photos, location, amenities, upcoming games and contacts."""
    cursor = await db.execute("SELECT * FROM grounds WHERE id = ?", (ground_id,))
    g = await cursor.fetchone()
    if not g:
        raise HTTPException(status_code=404, detail="Ground not found")
    can_manage = await _can_manage_ground_photos(user_id, ground_id, db)
    if g["is_approved"] != 1 and not can_manage and g["created_by"] != user_id:
        raise HTTPException(status_code=404, detail="Ground not found")

    photo_cursor = await db.execute(
        "SELECT id, filename, caption, is_main FROM ground_photos WHERE ground_id = ? ORDER BY is_main DESC, created_at DESC",
        (ground_id,)
    )
    photos = [
        {"id": p["id"], "filename": p["filename"], "caption": p["caption"], "is_main": bool(p["is_main"])}
        for p in await photo_cursor.fetchall()
    ]
    mod_cursor = await db.execute(
        """SELECT DISTINCT u.id, u.name, u.phone, ml.sport_type
           FROM moderator_locations ml JOIN users u ON ml.user_id = u.id
           WHERE ml.location = ? AND (ml.ground_name = ? OR ml.ground_name = '')
           ORDER BY u.name""",
        (g["location"], g["name"])
    )
    moderators = [
        {"user_id": m["id"], "name": m["name"], "phone": m["phone"], "sport_type": m["sport_type"] or "All Sports"}
        for m in await mod_cursor.fetchall()
    ]
    member_cursor = await db.execute(
        "SELECT 1 FROM ground_members WHERE user_id = ? AND ground_id = ?", (user_id, ground_id)
    )
    is_member = await member_cursor.fetchone() is not None
    request_cursor = await db.execute(
        "SELECT status FROM ground_join_requests WHERE user_id = ? AND ground_id = ?", (user_id, ground_id)
    )
    join_request = await request_cursor.fetchone()

    contact_visible = bool(g["contact_public"]) or can_manage
    sport_types = await _ground_sport_types(db, g)
    details = _ground_summary(g, sport_types, photos[0]["filename"] if photos else "")
    details.update({
        "sports": [s for s in (g["sports"] or "").split(",") if s],
        "currency": currency_for_country(g["country_code"]),
        "description": g["description"],
        "opening_hours": g["opening_hours"],
        "price_info": g["price_info"],
        "amenities": _parse_amenities(g["amenities"]),
        "amenities_other": g["amenities_other"],
        "sport_details": {
            sport: entry if contact_visible else {**entry, "contact_name": "", "contact_phone": ""}
            for sport, entry in _parse_amenities(g["sport_details"]).items()
            if isinstance(entry, dict)
        },
        "contact_public": bool(g["contact_public"]),
        "open_join": bool(g["open_join"]),
        "owner_name": g["owner_name"] if contact_visible else "",
        "owner_phone": g["owner_phone"] if contact_visible else "",
        "owner_email": g["owner_email"] if contact_visible else "",
        "photos": photos,
        "moderators": moderators,
        "upcoming_games": await _upcoming_games(db, g),
        "can_manage": can_manage,
        "is_member": is_member or can_manage,
        "join_request_status": join_request["status"] if join_request else "",
        "rejection_reason": g["rejection_reason"] if g["created_by"] == user_id or can_manage else "",
    })
    return details


@router.put("/grounds/{ground_id}/details")
async def update_ground_details(
    ground_id: int,
    req: GroundDetailsFields,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Ground managers, moderators of the ground, or admins edit location, owner, and amenity details."""
    cursor = await db.execute("SELECT id FROM grounds WHERE id = ?", (ground_id,))
    if not await cursor.fetchone():
        raise HTTPException(status_code=404, detail="Ground not found")
    if not await _can_manage_ground_photos(user_id, ground_id, db):
        raise HTTPException(status_code=403, detail="Only ground managers, moderators, or admins can edit ground details")
    await _apply_ground_details(db, ground_id, req)
    return {"message": "Ground details saved"}


async def _grant_ground_owner_access(db: aiosqlite.Connection, owner_id: int, ground: aiosqlite.Row, approved_by: int):
    await db.execute("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'ground_management')", (owner_id,))
    await db.execute(
        "INSERT OR IGNORE INTO ground_management_assignments (user_id, ground_id, assigned_by) VALUES (?, ?, ?)",
        (owner_id, ground["id"], approved_by)
    )
    await db.execute("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'moderator')", (owner_id,))
    await db.execute(
        "INSERT OR IGNORE INTO moderator_locations (user_id, location, ground_name, sport_type) VALUES (?, ?, ?, '')",
        (owner_id, ground["location"], ground["name"])
    )


class TurfAccessRequest(BaseModel):
    note: Optional[str] = ""


class TurfAccessReject(BaseModel):
    reason: Optional[str] = ""


async def _register_access(db: aiosqlite.Connection, user_id: int) -> dict:
    if await (await db.execute("SELECT 1 FROM user_roles WHERE user_id = ? AND role = 'admin'", (user_id,))).fetchone():
        return {"allowed": True, "status": "approved", "reason": ""}
    row = await (await db.execute(
        "SELECT status, reason FROM ground_register_requests WHERE user_id = ?", (user_id,)
    )).fetchone()
    status = row["status"] if row else "none"
    return {"allowed": status == "approved", "status": status, "reason": (row["reason"] if row else "") or ""}


@router.get("/ground-register-access")
async def get_ground_register_access(
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    return await _register_access(db, user_id)


@router.post("/ground-register-access/request")
async def request_ground_register_access(
    req: TurfAccessRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """User asks Admin for permission to add a new turf."""
    access = await _register_access(db, user_id)
    if access["allowed"]:
        return access
    if access["status"] == "pending":
        raise HTTPException(status_code=400, detail="Your request is already with Admin")
    note = (req.note or "").strip()[:300]
    await db.execute(
        """INSERT INTO ground_register_requests (user_id, status, note, reason, created_at)
           VALUES (?, 'pending', ?, '', CURRENT_TIMESTAMP)
           ON CONFLICT(user_id) DO UPDATE SET status = 'pending', note = excluded.note, reason = '',
             decided_by = NULL, decided_at = NULL, created_at = CURRENT_TIMESTAMP""",
        (user_id, note)
    )
    u = await (await db.execute("SELECT name, phone FROM users WHERE id = ?", (user_id,))).fetchone()
    who = f"{u['name']} ({u['phone']})" if u else "A user"
    admins = await (await db.execute("SELECT user_id FROM user_roles WHERE role = 'admin'")).fetchall()
    for admin in admins:
        await db.execute(
            "INSERT INTO notifications (user_id, type, message) VALUES (?, 'turf_access_request', ?)",
            (admin["user_id"], f"{who} wants to add a new turf." + (f" Details: {note}" if note else "") + " Review it in Ground Mgmt.")
        )
    await db.commit()
    return await _register_access(db, user_id)


@router.get("/ground-register-requests")
async def list_ground_register_requests(
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    await require_admin(user_id, db)
    rows = await (await db.execute(
        """SELECT r.id, r.user_id, r.note, r.created_at, u.name, u.phone
           FROM ground_register_requests r JOIN users u ON u.id = r.user_id
           WHERE r.status = 'pending' ORDER BY r.created_at"""
    )).fetchall()
    return [dict(r) for r in rows]


async def _decide_register_request(db: aiosqlite.Connection, req_id: int, admin_id: int, status: str, reason: str = ""):
    row = await (await db.execute("SELECT user_id FROM ground_register_requests WHERE id = ?", (req_id,))).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Request not found")
    await db.execute(
        "UPDATE ground_register_requests SET status = ?, reason = ?, decided_by = ?, decided_at = CURRENT_TIMESTAMP WHERE id = ?",
        (status, reason, admin_id, req_id)
    )
    msg = ("Admin approved your request. You can now use Register a Ground in Search Grounds." if status == "approved"
           else "Admin did not approve your request to add a new turf." + (f" Reason: {reason}" if reason else ""))
    await db.execute(
        "INSERT INTO notifications (user_id, type, message) VALUES (?, ?, ?)",
        (row["user_id"], f"turf_access_{status}", msg)
    )
    await db.commit()


@router.post("/ground-register-requests/{req_id}/approve")
async def approve_ground_register_request(
    req_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    await require_admin(user_id, db)
    await _decide_register_request(db, req_id, user_id, "approved")
    return {"message": "Approved"}


@router.post("/ground-register-requests/{req_id}/reject")
async def reject_ground_register_request(
    req_id: int,
    req: TurfAccessReject,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    await require_admin(user_id, db)
    await _decide_register_request(db, req_id, user_id, "rejected", (req.reason or "").strip()[:300])
    return {"message": "Rejected"}


@router.post("/grounds/register")
async def register_ground(
    req: RegisterGroundRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Any user registers their own ground. Admins approve it; the owner then becomes its Ground Manager."""
    name = req.name.strip()
    location = req.location.strip()
    if not name or not location:
        raise HTTPException(status_code=400, detail="Ground name and area are required")
    if not (req.owner_phone or "").strip():
        raise HTTPException(status_code=400, detail="Owner phone number is required")

    cursor = await db.execute(
        "SELECT COUNT(*) AS cnt FROM grounds WHERE created_by = ? AND is_approved = 0", (user_id,)
    )
    if (await cursor.fetchone())["cnt"] >= 5:
        raise HTTPException(status_code=400, detail="You already have 5 grounds awaiting approval")

    admin_cursor = await db.execute("SELECT 1 FROM user_roles WHERE user_id = ? AND role = 'admin'", (user_id,))
    is_admin = await admin_cursor.fetchone() is not None
    if not (await _register_access(db, user_id))["allowed"]:
        raise HTTPException(status_code=403, detail="Ask Admin to approve your request to add a new turf first")
    ground_code = await generate_ground_code(db)
    await db.execute("INSERT OR IGNORE INTO locations (name, created_by) VALUES (?, ?)", (location, user_id))
    try:
        cursor = await db.execute(
            "INSERT INTO grounds (name, location, created_by, is_approved, ground_code) VALUES (?, ?, ?, ?, ?)",
            (name, location, user_id, 1 if is_admin else 0, ground_code)
        )
    except aiosqlite.IntegrityError:
        raise HTTPException(status_code=400, detail="A ground with this name already exists in this area")
    ground_id = cursor.lastrowid
    await db.commit()
    await _apply_ground_details(db, ground_id, req)

    cursor = await db.execute("SELECT * FROM grounds WHERE id = ?", (ground_id,))
    ground = await cursor.fetchone()
    if is_admin:
        await _grant_ground_owner_access(db, user_id, ground, user_id)
    else:
        user_cursor = await db.execute("SELECT name FROM users WHERE id = ?", (user_id,))
        user_row = await user_cursor.fetchone()
        submitter = user_row["name"] if user_row else "A user"
        admins = await (await db.execute("SELECT user_id FROM user_roles WHERE role = 'admin'")).fetchall()
        for admin in admins:
            await db.execute(
                "INSERT INTO notifications (user_id, type, message) VALUES (?, 'ground_registration', ?)",
                (admin["user_id"], f"{submitter} registered a new ground: {location} - {name}. Please review it in Ground Mgmt.")
            )
    await db.commit()
    return {
        "id": ground_id,
        "is_approved": ground["is_approved"],
        "message": "Ground added" if is_admin else "Ground submitted. An admin will review it shortly.",
    }


@router.get("/my-ground-registrations")
async def my_ground_registrations(
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    cursor = await db.execute(
        "SELECT id, name, location, is_approved, rejection_reason, created_at FROM grounds WHERE created_by = ? ORDER BY created_at DESC",
        (user_id,)
    )
    return [
        {
            "id": r["id"],
            "display_name": f"{r['location']} - {r['name']}",
            "status": "approved" if r["is_approved"] == 1 else "pending" if r["is_approved"] == 0 else "rejected",
            "rejection_reason": r["rejection_reason"],
            "created_at": r["created_at"],
        }
        for r in await cursor.fetchall()
    ]


@router.get("/grounds/pending")
async def list_pending_grounds(
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    await require_admin(user_id, db)
    cursor = await db.execute(
        """SELECT g.*, u.name AS submitter_name, u.phone AS submitter_phone
           FROM grounds g LEFT JOIN users u ON g.created_by = u.id
           WHERE g.is_approved = 0 ORDER BY g.created_at"""
    )
    results = []
    for g in await cursor.fetchall():
        item = _ground_summary(g, [s for s in (g["sports"] or "").split(",") if s], await _main_photo(db, g["id"]))
        item.update({
            "owner_name": g["owner_name"],
            "owner_phone": g["owner_phone"],
            "owner_email": g["owner_email"],
            "description": g["description"],
            "submitter_id": g["created_by"],
            "submitter_name": g["submitter_name"] or "",
            "submitter_phone": g["submitter_phone"] or "",
            "created_at": g["created_at"],
        })
        results.append(item)
    return results


@router.post("/grounds/{ground_id}/approve")
async def approve_ground(
    ground_id: int,
    req: Optional[ApproveGroundRequest] = None,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Approve a registered ground and assign Ground Managers (defaults to the submitter)."""
    await require_admin(user_id, db)
    cursor = await db.execute("SELECT * FROM grounds WHERE id = ?", (ground_id,))
    ground = await cursor.fetchone()
    if not ground:
        raise HTTPException(status_code=404, detail="Ground not found")
    owner_id = ground["created_by"]
    if req is not None and req.manager_user_ids is not None:
        manager_ids = list(dict.fromkeys(req.manager_user_ids))
    else:
        manager_ids = [owner_id] if owner_id else []
    if not manager_ids:
        raise HTTPException(status_code=400, detail="Select at least one Ground Manager")
    placeholders = ",".join("?" for _ in manager_ids)
    found = await (await db.execute(
        f"SELECT id FROM users WHERE id IN ({placeholders}) AND deleted_at IS NULL", manager_ids
    )).fetchall()
    if len(found) != len(manager_ids):
        raise HTTPException(status_code=400, detail="One or more selected users were not found")

    await db.execute("UPDATE grounds SET is_approved = 1, rejection_reason = '' WHERE id = ?", (ground_id,))
    display = f"{ground['location']} - {ground['name']}"
    for manager_id in manager_ids:
        if manager_id == owner_id:
            await _grant_ground_owner_access(db, manager_id, ground, user_id)
        else:
            await db.execute("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'ground_management')", (manager_id,))
            await db.execute(
                "INSERT OR IGNORE INTO ground_management_assignments (user_id, ground_id, assigned_by) VALUES (?, ?, ?)",
                (manager_id, ground_id, user_id)
            )
        await db.execute(
            "INSERT INTO notifications (user_id, type, message) VALUES (?, 'ground_approved', ?)",
            (manager_id, f"Ground {display} is approved. You are now its Ground Manager.")
        )
    if owner_id and owner_id not in manager_ids:
        await db.execute(
            "INSERT INTO notifications (user_id, type, message) VALUES (?, 'ground_approved', ?)",
            (owner_id, f"Your ground {display} is approved.")
        )
    await db.commit()
    return {"message": "Ground approved", "manager_user_ids": manager_ids}


@router.post("/grounds/{ground_id}/reject")
async def reject_ground(
    ground_id: int,
    req: RejectGroundRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    await require_admin(user_id, db)
    cursor = await db.execute("SELECT * FROM grounds WHERE id = ?", (ground_id,))
    ground = await cursor.fetchone()
    if not ground:
        raise HTTPException(status_code=404, detail="Ground not found")
    if ground["is_approved"] == 1:
        raise HTTPException(status_code=400, detail="Ground is already approved")
    reason = req.reason.strip()[:300]
    await db.execute("UPDATE grounds SET is_approved = -1, rejection_reason = ? WHERE id = ?", (reason, ground_id))
    if ground["created_by"]:
        await db.execute(
            "INSERT INTO notifications (user_id, type, message) VALUES (?, 'ground_rejected', ?)",
            (ground["created_by"], f"Your ground {ground['location']} - {ground['name']} was not approved." + (f" Reason: {reason}" if reason else ""))
        )
    await db.commit()
    return {"message": "Ground rejected"}
