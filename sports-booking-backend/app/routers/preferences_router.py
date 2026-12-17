from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from typing import Optional, Dict
import aiosqlite

from ..database import get_db, get_app_setting, set_app_setting
from ..auth import get_current_user_id

router = APIRouter(prefix="/api/preferences", tags=["preferences"])


class UpdatePreferenceRequest(BaseModel):
    sport_type: str
    default_max_players: int


class UpdateRoleThemeRequest(BaseModel):
    role: str
    primary_color: str
    header_bg: str
    button_bg: str
    button_hover: str
    accent_color: str


async def require_admin_or_moderator(user_id: int, db: aiosqlite.Connection):
    cursor = await db.execute(
        "SELECT role FROM user_roles WHERE user_id = ? AND role IN ('admin', 'moderator')", (user_id,)
    )
    row = await cursor.fetchone()
    if not row:
        raise HTTPException(status_code=403, detail="Admin or Moderator access required")


async def require_admin(user_id: int, db: aiosqlite.Connection):
    cursor = await db.execute(
        "SELECT role FROM user_roles WHERE user_id = ? AND role = 'admin'", (user_id,)
    )
    row = await cursor.fetchone()
    if not row:
        raise HTTPException(status_code=403, detail="Admin access required")


@router.get("")
async def get_preferences(
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    cursor = await db.execute("SELECT * FROM moderator_preferences ORDER BY sport_type")
    rows = await cursor.fetchall()
    return [{"sport_type": r["sport_type"], "default_max_players": r["default_max_players"]} for r in rows]


@router.put("")
async def update_preference(
    req: UpdatePreferenceRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    await require_admin_or_moderator(user_id, db)

    await db.execute(
        "INSERT INTO moderator_preferences (sport_type, default_max_players) VALUES (?, ?) "
        "ON CONFLICT(sport_type) DO UPDATE SET default_max_players = ?",
        (req.sport_type, req.default_max_players, req.default_max_players)
    )
    await db.commit()
    return {"message": "Preference updated", "sport_type": req.sport_type, "default_max_players": req.default_max_players}


class GameDefaultsRequest(BaseModel):
    default_payee_user_id: Optional[int] = None  # 0 clears it
    default_quit_penalty_hours: Optional[int] = None
    default_potd_delay_minutes: Optional[int] = None
    allow_position_selection: Optional[bool] = None
    show_quit_penalty: Optional[bool] = None
    pay_first_enabled: Optional[bool] = None
    default_payment_collection: Optional[str] = None
    roster_edit_days: Optional[int] = None
    late_quit_hours: Optional[int] = None
    show_decimal_amounts: Optional[bool] = None
    payment_reminder_gap_hours: Optional[int] = None
    max_guests_per_player: Optional[int] = None


class GuestLimitRequest(BaseModel):
    max_guests: Optional[int] = None  # None = use the default


async def game_defaults(db: aiosqlite.Connection) -> dict:
    """Moderator preferences applied to every new game."""
    payee_raw = await get_app_setting(db, "default_payee_user_id", "")
    payee_id = int(payee_raw) if payee_raw.isdigit() else None
    if payee_raw == "":
        # Older installs picked the Payment Receiver by name; save that choice so it shows (and can be cleared) in Preferences.
        rows = await (await db.execute(
            "SELECT id FROM users WHERE deleted_at IS NULL AND (name LIKE 'Sriram%' OR first_name LIKE 'Sriram%')"
        )).fetchall()
        payee_id = rows[0]["id"] if len(rows) == 1 else None
        await set_app_setting(db, "default_payee_user_id", str(payee_id) if payee_id else "none")
    payee = None
    if payee_id:
        row = await (await db.execute("SELECT id, name, phone FROM users WHERE id = ?", (payee_id,))).fetchone()
        if row:
            payee = {"id": row["id"], "name": row["name"], "phone": row["phone"]}
    return {
        "default_payee_user_id": payee["id"] if payee else None,
        "default_payee": payee,
        "default_quit_penalty_hours": int(await get_app_setting(db, "default_quit_penalty_hours", "0") or 0),
        "default_potd_delay_minutes": int(await get_app_setting(db, "default_potd_delay_minutes", "1440") or 1440),
        "allow_position_selection": (await get_app_setting(db, "allow_position_selection", "false")) == "true",
        "show_quit_penalty": (await get_app_setting(db, "show_quit_penalty", "false")) == "true",
        "pay_first_enabled": (await get_app_setting(db, "pay_first_enabled", "false")) == "true",
        "default_payment_collection": (await get_app_setting(db, "default_payment_collection", "offline")) or "offline",
        "roster_edit_days": int(await get_app_setting(db, "roster_edit_days", "3") or 3),
        "late_quit_hours": int(await get_app_setting(db, "late_quit_hours", "2") or 0),
        "show_decimal_amounts": (await get_app_setting(db, "show_decimal_amounts", "false")) == "true",
        "payment_reminder_gap_hours": int(await get_app_setting(db, "payment_reminder_gap_hours", "24") or 24),
        "max_guests_per_player": int(await get_app_setting(db, "max_guests_per_player", "3") or 0),
    }


@router.get("/game-defaults")
async def get_game_defaults(
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    return await game_defaults(db)


@router.put("/game-defaults")
async def update_game_defaults(
    req: GameDefaultsRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    await require_admin_or_moderator(user_id, db)
    if req.default_payee_user_id is not None:
        await set_app_setting(db, "default_payee_user_id", str(req.default_payee_user_id) if req.default_payee_user_id > 0 else "none")
    if req.default_quit_penalty_hours is not None:
        if not 0 <= req.default_quit_penalty_hours <= 72:
            raise HTTPException(status_code=400, detail="Quit penalty must be 0-72 hours")
        await set_app_setting(db, "default_quit_penalty_hours", str(req.default_quit_penalty_hours))
    if req.default_potd_delay_minutes is not None:
        if not 1 <= req.default_potd_delay_minutes <= 10080:
            raise HTTPException(status_code=400, detail="Player of the Day time must be 1-10080 minutes")
        await set_app_setting(db, "default_potd_delay_minutes", str(req.default_potd_delay_minutes))
    if req.allow_position_selection is not None:
        await set_app_setting(db, "allow_position_selection", "true" if req.allow_position_selection else "false")
    if req.show_quit_penalty is not None:
        await set_app_setting(db, "show_quit_penalty", "true" if req.show_quit_penalty else "false")
    if req.pay_first_enabled is not None:
        await set_app_setting(db, "pay_first_enabled", "true" if req.pay_first_enabled else "false")
    if req.default_payment_collection is not None:
        if req.default_payment_collection not in ("offline", "app"):
            raise HTTPException(status_code=400, detail="default_payment_collection must be 'offline' or 'app'")
        await set_app_setting(db, "default_payment_collection", req.default_payment_collection)
    if req.roster_edit_days is not None:
        if not 1 <= req.roster_edit_days <= 365:
            raise HTTPException(status_code=400, detail="Days to edit players must be 1-365")
        await set_app_setting(db, "roster_edit_days", str(req.roster_edit_days))
    if req.late_quit_hours is not None:
        if not 0 <= req.late_quit_hours <= 72:
            raise HTTPException(status_code=400, detail="Late quit hours must be 0-72")
        await set_app_setting(db, "late_quit_hours", str(req.late_quit_hours))
    if req.payment_reminder_gap_hours is not None:
        if not 1 <= req.payment_reminder_gap_hours <= 168:
            raise HTTPException(status_code=400, detail="Reminder gap must be 1-168 hours")
        await set_app_setting(db, "payment_reminder_gap_hours", str(req.payment_reminder_gap_hours))
    if req.show_decimal_amounts is not None:
        await set_app_setting(db, "show_decimal_amounts", "true" if req.show_decimal_amounts else "false")
    if req.max_guests_per_player is not None:
        if not 0 <= req.max_guests_per_player <= 10:
            raise HTTPException(status_code=400, detail="Guests per player must be 0-10")
        await set_app_setting(db, "max_guests_per_player", str(req.max_guests_per_player))
    return await game_defaults(db)


@router.get("/guest-limits")
async def list_guest_limits(
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Players whose guest limit differs from the default."""
    await require_admin_or_moderator(user_id, db)
    rows = await (await db.execute(
        "SELECT id, name, phone, max_guests FROM users WHERE max_guests IS NOT NULL AND deleted_at IS NULL ORDER BY name"
    )).fetchall()
    return [{"id": r["id"], "name": r["name"], "phone": ("•••• " + r["phone"][-4:]) if r["phone"] else "", "max_guests": r["max_guests"]} for r in rows]


@router.get("/player-search")
async def player_search(
    search: str = "",
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Find real players by name or phone for moderator preference cards (phones are masked)."""
    await require_admin_or_moderator(user_id, db)
    term = search.strip()
    if len(term) < 2:
        return []
    like = "%" + term.replace("%", r"\%").replace("_", r"\_") + "%"
    rows = await (await db.execute(
        r"""SELECT id, name, phone FROM users
           WHERE COALESCE(is_guest, 0) = 0 AND deleted_at IS NULL
             AND (name LIKE ? ESCAPE '\' OR first_name LIKE ? ESCAPE '\' OR last_name LIKE ? ESCAPE '\' OR phone LIKE ? ESCAPE '\')
           ORDER BY name LIMIT 20""", (like, like, like, like)
    )).fetchall()
    return [{"id": r["id"], "name": r["name"], "phone": ("•••• " + (r["phone"] or "")[-4:]) if r["phone"] else ""} for r in rows]


class LinkGuestRequest(BaseModel):
    user_id: int


@router.get("/guests")
async def list_guests(
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Guests not yet linked to a real player, with the games they played."""
    await require_admin_or_moderator(user_id, db)
    rows = await (await db.execute(
        """SELECT u.id, u.name, h.name AS host_name, COUNT(gp.id) AS games, MAX(g.game_date) AS last_game
           FROM users u LEFT JOIN users h ON h.id = u.guest_of
           LEFT JOIN game_players gp ON gp.user_id = u.id LEFT JOIN games g ON g.id = gp.game_id
           WHERE u.is_guest = 1 AND u.merged_into IS NULL
           GROUP BY u.id HAVING COUNT(gp.id) > 0 ORDER BY last_game DESC, u.id DESC"""
    )).fetchall()
    return [{"id": r["id"], "name": r["name"], "host_name": r["host_name"] or "", "games": r["games"],
             "last_game": r["last_game"] or ""} for r in rows]


@router.post("/guests/{guest_id}/link")
async def link_guest(
    guest_id: int,
    req: LinkGuestRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Move a guest's games, goals, votes and payments to a real player. Old games then show the player,
    with a note that they came as the guest (e.g. "Sarvagya +1")."""
    await require_admin_or_moderator(user_id, db)
    guest = await (await db.execute(
        "SELECT id, name FROM users WHERE id = ? AND is_guest = 1 AND merged_into IS NULL", (guest_id,))).fetchone()
    if not guest:
        raise HTTPException(status_code=404, detail="Guest not found or already linked")
    target = await (await db.execute(
        "SELECT id, name FROM users WHERE id = ? AND COALESCE(is_guest, 0) = 0 AND deleted_at IS NULL", (req.user_id,))).fetchone()
    if not target:
        raise HTTPException(status_code=404, detail="Player not found")
    clash = await (await db.execute(
        """SELECT g.title, g.game_date FROM game_players a JOIN game_players b ON a.game_id = b.game_id
           JOIN games g ON g.id = a.game_id WHERE a.user_id = ? AND b.user_id = ?""", (guest_id, req.user_id))).fetchall()
    if clash:
        games = ", ".join(f"{c['title']} ({c['game_date']})" for c in clash)
        raise HTTPException(status_code=400, detail=f"{target['name']} and {guest['name']} are both in: {games}. Remove one of them first.")
    await db.execute("UPDATE game_players SET guest_label = ? WHERE user_id = ?", (guest["name"], guest_id))
    for table, col in (("game_players", "user_id"), ("payments", "user_id"), ("goal_scorers", "user_id"),
                       ("goal_times", "user_id"), ("potd_votes", "player_id"), ("game_events", "user_id"),
                       ("payment_reminders", "user_id"), ("payment_orders", "user_id"),
                       ("payment_settlements", "user_id")):
        await db.execute(f"UPDATE OR IGNORE {table} SET {col} = ? WHERE {col} = ?", (req.user_id, guest_id))
    await db.execute("DELETE FROM payment_reminders WHERE user_id = ?", (guest_id,))
    await db.execute("UPDATE users SET merged_into = ?, deleted_at = CURRENT_TIMESTAMP WHERE id = ?", (req.user_id, guest_id))
    await db.commit()
    return {"message": f"{guest['name']} is now linked to {target['name']}"}


@router.put("/guest-limits/{target_user_id}")
async def set_guest_limit(
    target_user_id: int,
    req: GuestLimitRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    await require_admin_or_moderator(user_id, db)
    if req.max_guests is not None and not 0 <= req.max_guests <= 10:
        raise HTTPException(status_code=400, detail="Guests must be 0-10")
    cur = await db.execute("UPDATE users SET max_guests = ? WHERE id = ? AND COALESCE(is_guest, 0) = 0",
                           (req.max_guests, target_user_id))
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="User not found")
    await db.commit()
    return {"message": "Guest limit updated"}


class AppLinksRequest(BaseModel):
    play_store_url: Optional[str] = None
    app_store_url: Optional[str] = None


async def app_links(db: aiosqlite.Connection) -> dict:
    return {
        "play_store_url": await get_app_setting(db, "play_store_url", "") or "",
        "app_store_url": await get_app_setting(db, "app_store_url", "") or "",
    }


@router.get("/app-links")
async def get_app_links(db: aiosqlite.Connection = Depends(get_db)):
    """Public: store links shown when someone opens an invite link."""
    return await app_links(db)


@router.put("/app-links")
async def update_app_links(
    req: AppLinksRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    await require_admin(user_id, db)
    for key in ("play_store_url", "app_store_url"):
        val = getattr(req, key)
        if val is None:
            continue
        val = val.strip()
        if val and not val.startswith("https://"):
            raise HTTPException(status_code=400, detail="Store links must start with https://")
        await set_app_setting(db, key, val)
    return await app_links(db)


@router.get("/pay-first-players")
async def list_pay_first_players(
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    await require_admin_or_moderator(user_id, db)
    rows = await (await db.execute(
        "SELECT id, name, phone FROM users WHERE always_prepay = 1 AND deleted_at IS NULL ORDER BY name"
    )).fetchall()
    return [{"id": r["id"], "name": r["name"], "phone": r["phone"]} for r in rows]


@router.get("/role-themes")
async def get_role_themes(
    db: aiosqlite.Connection = Depends(get_db)
):
    """Get theme settings for all roles. Public endpoint (no auth required for login page theming)."""
    cursor = await db.execute("SELECT * FROM role_theme_settings ORDER BY role")
    rows = await cursor.fetchall()
    result: Dict[str, dict] = {}
    for r in rows:
        result[r["role"]] = {
            "primary_color": r["primary_color"],
            "header_bg": r["header_bg"],
            "button_bg": r["button_bg"],
            "button_hover": r["button_hover"],
            "accent_color": r["accent_color"],
        }
    # Fill in defaults for any missing roles
    defaults = {
        "admin": {"primary_color": "#7f1d1d", "header_bg": "#7f1d1d", "button_bg": "#7f1d1d", "button_hover": "#991b1b", "accent_color": "#7f1d1d"},
        "moderator": {"primary_color": "#1d4ed8", "header_bg": "#1d4ed8", "button_bg": "#1d4ed8", "button_hover": "#1e40af", "accent_color": "#1d4ed8"},
        "ground_management": {"primary_color": "#6b7280", "header_bg": "#6b7280", "button_bg": "#6b7280", "button_hover": "#4b5563", "accent_color": "#6b7280"},
        "user": {"primary_color": "#16a34a", "header_bg": "#16a34a", "button_bg": "#16a34a", "button_hover": "#15803d", "accent_color": "#16a34a"},
        "readonly": {"primary_color": "#16a34a", "header_bg": "#16a34a", "button_bg": "#16a34a", "button_hover": "#15803d", "accent_color": "#16a34a"},
    }
    for role, theme in defaults.items():
        if role not in result:
            result[role] = theme
    return result


@router.put("/role-themes")
async def update_role_theme(
    req: UpdateRoleThemeRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Update theme settings for a role. Admin only."""
    await require_admin(user_id, db)

    valid_roles = ["admin", "moderator", "ground_management", "user", "readonly"]
    if req.role not in valid_roles:
        raise HTTPException(status_code=400, detail=f"Invalid role. Must be one of: {', '.join(valid_roles)}")

    await db.execute(
        """INSERT INTO role_theme_settings (role, primary_color, header_bg, button_bg, button_hover, accent_color, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(role) DO UPDATE SET
             primary_color = ?, header_bg = ?, button_bg = ?, button_hover = ?, accent_color = ?,
             updated_by = ?, updated_at = CURRENT_TIMESTAMP""",
        (req.role, req.primary_color, req.header_bg, req.button_bg, req.button_hover, req.accent_color, user_id,
         req.primary_color, req.header_bg, req.button_bg, req.button_hover, req.accent_color, user_id)
    )
    await db.commit()
    return {"message": f"Theme for {req.role} updated", "role": req.role}


@router.get("/{sport_type}")
async def get_preference_for_sport(
    sport_type: str,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    cursor = await db.execute(
        "SELECT * FROM moderator_preferences WHERE sport_type = ?", (sport_type,)
    )
    row = await cursor.fetchone()
    if not row:
        return {"sport_type": sport_type, "default_max_players": 10}
    return {"sport_type": row["sport_type"], "default_max_players": row["default_max_players"]}
