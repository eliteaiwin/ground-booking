from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form
from pydantic import BaseModel
from typing import Optional, List
import aiosqlite
import os
import uuid
import shutil
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from ..database import get_db, get_app_setting
from ..auth import get_current_user_id
from .games_router import can_moderate_game, create_notification, APP_TIMEZONE, _local_now
from ..pitches import user_group_ids
from .users_router import is_super_admin
from ..slots import SLOT_SQL, GROUND_JOIN, WHOLE_GROUND

router = APIRouter(prefix="/api/discussions", tags=["discussions"])

# Directory for uploaded media files
UPLOAD_DIR = os.environ.get("UPLOAD_DIR", "/data/uploads" if os.path.exists("/data") else os.path.join(os.path.dirname(__file__), "..", "..", "uploads"))
os.makedirs(UPLOAD_DIR, exist_ok=True)


class PostMessageRequest(BaseModel):
    message: str
    game_id: Optional[int] = None
    ground_id: Optional[int] = None
    slot: Optional[str] = None
    parent_id: Optional[int] = None
    mention_user_ids: Optional[List[int]] = None


class GalleryRequest(BaseModel):
    in_gallery: bool


class CleanupRequest(BaseModel):
    older_than_days: Optional[int] = None
    game_id: Optional[int] = None
    what: str = "all"  # all | messages | media


MEDIA_MAX = {"photo": (10 * 1024 * 1024, "10MB"), "video": (50 * 1024 * 1024, "50MB"), "doc": (20 * 1024 * 1024, "20MB")}
DOC_EXTS = {".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".txt", ".csv", ".rtf", ".odt", ".ods", ".zip"}


class DeleteRangeRequest(BaseModel):
    from_date: str
    to_date: str


def _ground_label(g) -> str:
    return f"{g['location']} - {g['name']}" if g["location"] else g["name"]


DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
SLOT_MEMBER_DAYS = 90


def _clock(minutes: int):
    h, m = (minutes // 60) % 24, minutes % 60
    return f"{h % 12 or 12}:{m:02d}", "AM" if h < 12 else "PM"


def slot_label(slot: str) -> str:
    """'3|20:00|90' -> 'Wed 8:00 – 9:30 PM'."""
    try:
        wd, t, dur = slot.split("|")
        start = int(t[:2]) * 60 + int(t[3:5])
        s, sp = _clock(start)
        e, ep = _clock(start + int(dur))
        return f"{DAYS[int(wd)]} {s}{'' if sp == ep else ' ' + sp} – {e} {ep}"
    except (ValueError, IndexError):
        return slot


async def _chat_rooms(db: aiosqlite.Connection, user_id: int) -> dict:
    """Slot chats the user may read, keyed (ground_id, slot). A slot is a ground's weekly game time
    (weekday + start + duration). Members: players/nominees/wait-list of that slot's games in the last
    SLOT_MEMBER_DAYS days or upcoming, and its moderators. Super Admins see all; Ground Admins all of their grounds."""
    admin = await _is_admin(db, user_id)
    ground_admin = {r["ground_id"] for r in await (await db.execute(
        "SELECT ground_id FROM ground_admin_assignments WHERE user_id = ?", (user_id,))).fetchall()}
    blocked = set() if admin else {r["ground_id"] for r in await (await db.execute(
        "SELECT ground_id FROM blocked_ground_users WHERE user_id = ?", (user_id,))).fetchall()}
    my_groups = await user_group_ids(db, user_id)
    cutoff = (_local_now() - timedelta(days=SLOT_MEMBER_DAYS)).strftime("%Y-%m-%d")
    today = _local_now().strftime("%Y-%m-%d")
    subs = await (await db.execute(
        "SELECT ground_id, slot, left_at FROM slot_subscriptions WHERE user_id = ?", (user_id,))).fetchall()
    joined = {(s["ground_id"], s["slot"]) for s in subs if s["left_at"] is None}
    left = {(s["ground_id"], s["slot"]) for s in subs if s["left_at"] is not None}
    rows = await (await db.execute(
        f"""SELECT g.id, g.game_date, g.status, g.created_by, g.moderator_group_id, gr.id AS gid, gr.name AS gname,
                   gr.location AS location, {SLOT_SQL.format(g='g')} AS slot,
                   EXISTS(SELECT 1 FROM game_players gp WHERE gp.game_id = g.id AND gp.user_id = ?) AS played
            FROM games g JOIN grounds gr ON {GROUND_JOIN.format(g='g')}""", (user_id,))).fetchall()
    rooms: dict = {}
    for r in rows:
        if r["gid"] in blocked or not r["slot"]:
            continue
        left_here = (r["gid"], WHOLE_GROUND) in left or (r["gid"], r["slot"]) in left
        member = admin or r["gid"] in ground_admin or (not left_here and (
            (r["gid"], r["slot"]) in joined or (r["game_date"] >= cutoff and (
                r["played"] or r["created_by"] == user_id or (r["moderator_group_id"] in my_groups))))) or (
            left_here and r["played"] and r["game_date"] >= today)
        room = rooms.setdefault((r["gid"], r["slot"]), {
            "ground_id": r["gid"], "ground_name": _ground_label({"name": r["gname"], "location": r["location"]}),
            "slot": r["slot"], "slot_label": slot_label(r["slot"]), "weekday": int(r["slot"].split("|")[0]),
            "member": False, "games": []})
        room["member"] = room["member"] or bool(member)
        room["games"].append((r["game_date"], r["status"]))
    return {k: v for k, v in rooms.items() if v["member"]}


async def _chat_ground_ids(db: aiosqlite.Connection, user_id: int) -> set:
    return {gid for gid, _ in await _chat_rooms(db, user_id)}


async def _room_slots(db: aiosqlite.Connection, user_id: int, ground_id: int, slot: Optional[str]) -> List[str]:
    """Slots of ground_id the request covers: the given slot, or (older apps without slots) all the user's slots there."""
    rooms = await _chat_rooms(db, user_id)
    if slot is not None:
        if (ground_id, slot) not in rooms:
            raise HTTPException(status_code=403, detail="You are not in this game slot's chat")
        return [slot]
    mine = sorted((r for (g, _), r in rooms.items() if g == ground_id), key=_room_rank)
    if not mine:
        raise HTTPException(status_code=403, detail="You are not in this group's chat")
    return [r["slot"] for r in mine]


def _room_rank(room: dict):
    """Default chat order: voting open / game on (soonest first), then a game completed in the last 2 days,
    then unread, then latest message."""
    today = _local_now().strftime("%Y-%m-%d")
    recent = (_local_now() - timedelta(days=2)).strftime("%Y-%m-%d")
    live = [d for d, st in room["games"] if st in ("voting_open", "in_progress") and d >= today]
    done = [d for d, st in room["games"] if st == "completed" and recent <= d <= today]
    if live:
        return (0, min(live), "")
    if done:
        return (1, "", _invert(max(done)))
    if room.get("unread"):
        return (2, "", _invert(room.get("last_at") or ""))
    return (3, "", _invert(room.get("last_at") or ""))


def _invert(s: str) -> str:
    return "".join(chr(0x10FFFF - ord(c)) for c in s)


def _in_slots(slots: List[str], col: str = "dm.chat_slot") -> str:
    return f"{col} IN ({','.join('?' * len(slots))})"


async def _room_of_game(db: aiosqlite.Connection, game_id: Optional[int]):
    if not game_id:
        return None
    r = await (await db.execute(
        f"""SELECT gr.id AS gid, {SLOT_SQL.format(g='g')} AS slot FROM games g JOIN grounds gr ON {GROUND_JOIN.format(g='g')}
            WHERE g.id = ? ORDER BY gr.id LIMIT 1""", (game_id,))).fetchone()
    return (r["gid"], r["slot"]) if r else None


async def _ground_of_game(db: aiosqlite.Connection, game_id: Optional[int]) -> Optional[int]:
    room = await _room_of_game(db, game_id)
    return room[0] if room else None


async def _last_read(db: aiosqlite.Connection, user_id: int, ground_id: int, slot: str) -> int:
    r = await (await db.execute("SELECT last_read_id FROM chat_slot_reads WHERE user_id = ? AND ground_id = ? AND slot = ?",
                                (user_id, ground_id, slot))).fetchone()
    if r:
        return r["last_read_id"]
    return int(await get_app_setting(db, "chat_read_baseline", "0") or 0)


async def _set_read(db: aiosqlite.Connection, user_id: int, ground_id: int, slot: str, msg_id: int):
    await db.execute("INSERT INTO chat_slot_reads (user_id, ground_id, slot, last_read_id) VALUES (?, ?, ?, ?) "
                     "ON CONFLICT(user_id, ground_id, slot) DO UPDATE SET last_read_id = MAX(last_read_id, excluded.last_read_id)",
                     (user_id, ground_id, slot, msg_id))


async def _unread(db: aiosqlite.Connection, user_id: int, ground_id: int, slot: str) -> int:
    return (await (await db.execute(
        "SELECT COUNT(*) AS c FROM discussion_messages WHERE ground_id = ? AND chat_slot = ? AND id > ? AND user_id != ?",
        (ground_id, slot, await _last_read(db, user_id, ground_id, slot), user_id))).fetchone())["c"]


def _local_day_to_utc(day: str, add_days: int = 0) -> str:
    try:
        d = datetime.strptime(day, "%Y-%m-%d") + timedelta(days=add_days)
    except ValueError:
        raise HTTPException(status_code=400, detail="Dates must be YYYY-MM-DD")
    return d.replace(tzinfo=ZoneInfo(APP_TIMEZONE)).astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


async def _has_role(db: aiosqlite.Connection, user_id: int, role: str) -> bool:
    return await (await db.execute(
        "SELECT 1 FROM user_roles WHERE user_id = ? AND role = ?", (user_id, role)
    )).fetchone() is not None


async def _is_admin(db: aiosqlite.Connection, user_id: int) -> bool:
    return await _has_role(db, user_id, "admin") or await is_super_admin(user_id, db)


async def _is_staff(db: aiosqlite.Connection, user_id: int, game_id: Optional[int]) -> bool:
    """Admins, super admins and the game's moderators may delete anything in its discussion."""
    if await _is_admin(db, user_id):
        return True
    if not await _has_role(db, user_id, "moderator"):
        return False
    return game_id is None or await can_moderate_game(user_id, game_id, db)


async def _require_admin(db: aiosqlite.Connection, user_id: int):
    if not await _is_admin(db, user_id):
        raise HTTPException(status_code=403, detail="Admin access required")


async def _in_game_chat(db: aiosqlite.Connection, user_id: int, game_id: Optional[int]) -> bool:
    """A game's chat: admins, its moderators, people on its list (or their guests' host) and members of its slot chat."""
    if not game_id or not await (await db.execute("SELECT 1 FROM games WHERE id = ?", (game_id,))).fetchone():
        return False
    if await _is_admin(db, user_id) or await can_moderate_game(user_id, game_id, db):
        return True
    if await (await db.execute(
        """SELECT 1 FROM game_players gp JOIN users u ON u.id = gp.user_id
           WHERE gp.game_id = ? AND (gp.user_id = ? OR u.guest_of = ?) LIMIT 1""", (game_id, user_id, user_id))).fetchone():
        return True
    room = await _room_of_game(db, game_id)
    return bool(room) and room in await _chat_rooms(db, user_id)


async def _require_game_chat(db: aiosqlite.Connection, user_id: int, game_id: Optional[int]):
    if not game_id or not await (await db.execute("SELECT 1 FROM games WHERE id = ?", (game_id,))).fetchone():
        raise HTTPException(status_code=422, detail="Choose a valid game, or a ground and slot, to chat in")
    if not await _in_game_chat(db, user_id, game_id):
        raise HTTPException(status_code=403, detail="You are not in this game's chat")


async def _require_room(db: aiosqlite.Connection, user_id: int, ground_id: Optional[int], slot: Optional[str]) -> tuple:
    """A ground + weekly slot chat the user is a member of: 422 if it doesn't exist, 403 if not a member."""
    if ground_id is None or not slot:
        raise HTTPException(status_code=422, detail="ground_id and slot are required")
    if (ground_id, slot) in await _chat_rooms(db, user_id):
        return (ground_id, slot)
    exists = await (await db.execute(
        f"""SELECT 1 FROM games g JOIN grounds gr ON {GROUND_JOIN.format(g='g')}
            WHERE gr.id = ? AND {SLOT_SQL.format(g='g')} = ? LIMIT 1""", (ground_id, slot))).fetchone()
    if not exists:
        raise HTTPException(status_code=422, detail="That ground and slot chat doesn't exist")
    raise HTTPException(status_code=403, detail="You are not in this game slot's chat")


async def _can_see(db: aiosqlite.Connection, user_id: int, ground_id, slot, game_id) -> bool:
    """Whether the user may read something stored in a slot chat or a game chat."""
    if ground_id is not None and slot:
        return (ground_id, slot) in await _chat_rooms(db, user_id)
    if game_id:
        return await _in_game_chat(db, user_id, game_id)
    return await _is_admin(db, user_id)


async def _require_media_access(db: aiosqlite.Connection, user_id: int, media):
    if not await _can_see(db, user_id, media["ground_id"], media["chat_slot"], media["game_id"]):
        raise HTTPException(status_code=403, detail="You are not in this chat")


async def _save_upload(file: UploadFile, media_type: str) -> tuple[str, int]:
    max_size, size_label = MEDIA_MAX[media_type]
    chunks = []
    total = 0
    while chunk := await file.read(8192):
        total += len(chunk)
        if total > max_size:
            raise HTTPException(status_code=400, detail=f"File too large. Max size: {size_label}")
        chunks.append(chunk)
    ext = os.path.splitext(file.filename or "upload")[1] or (".jpg" if media_type == "photo" else ".mp4")
    unique_name = f"{uuid.uuid4().hex}{ext}"
    with open(os.path.join(UPLOAD_DIR, unique_name), "wb") as f:
        f.write(b"".join(chunks))
    return unique_name, total


def _file_size(row) -> int:
    if row["file_size"]:
        return row["file_size"]
    try:
        return os.path.getsize(os.path.join(UPLOAD_DIR, row["file_path"]))
    except OSError:
        return 0


async def _delete_media(db: aiosqlite.Connection, media_id: int) -> int:
    """Permanently remove a photo/video, its file, comments and reactions. Returns bytes freed."""
    row = await (await db.execute("SELECT * FROM discussion_media WHERE id = ?", (media_id,))).fetchone()
    if not row:
        return 0
    size = _file_size(row)
    try:
        os.remove(os.path.join(UPLOAD_DIR, row["file_path"]))
    except OSError:
        pass
    await db.execute("DELETE FROM emoji_reactions WHERE target_type = 'media_comment' AND target_id IN (SELECT id FROM media_comments WHERE media_id = ?)", (media_id,))
    await db.execute("DELETE FROM media_comments WHERE media_id = ?", (media_id,))
    await db.execute("DELETE FROM emoji_reactions WHERE target_type = 'media' AND target_id = ?", (media_id,))
    await db.execute("DELETE FROM discussion_media WHERE id = ?", (media_id,))
    await db.execute("UPDATE discussion_messages SET media_id = NULL WHERE media_id = ?", (media_id,))
    return size


async def _delete_message(db: aiosqlite.Connection, message_id: int) -> int:
    freed = 0
    rows = await (await db.execute(
        "SELECT id, media_id FROM discussion_messages WHERE id = ? OR parent_id = ?", (message_id, message_id)
    )).fetchall()
    for r in rows:
        if r["media_id"]:
            media = await (await db.execute("SELECT in_gallery FROM discussion_media WHERE id = ?", (r["media_id"],))).fetchone()
            if media and not media["in_gallery"]:
                freed += await _delete_media(db, r["media_id"])
        await db.execute("DELETE FROM emoji_reactions WHERE target_type = 'message' AND target_id = ?", (r["id"],))
        await db.execute("DELETE FROM notifications WHERE type = 'mention' AND ref_id = ?", (r["id"],))
    await db.execute("DELETE FROM discussion_messages WHERE parent_id = ?", (message_id,))
    await db.execute("DELETE FROM discussion_messages WHERE id = ?", (message_id,))
    return freed


async def _media_brief(db: aiosqlite.Connection, media_id: Optional[int]) -> Optional[dict]:
    if not media_id:
        return None
    m = await (await db.execute("SELECT * FROM discussion_media WHERE id = ?", (media_id,))).fetchone()
    if not m:
        return None
    return {"id": m["id"], "media_type": m["media_type"], "in_gallery": bool(m["in_gallery"]),
            "file_path": _media_url(m), "user_id": m["user_id"], "file_name": m["file_name"], "file_size": _file_size(m)}


def _media_url(m) -> str:
    return f"/api/discussions/media/blob/{m['file_path']}"


async def _notify_mentions(db: aiosqlite.Connection, sender_id: int, game_id: Optional[int], text: str, ids: Optional[List[int]],
                           msg_id: Optional[int] = None, ground_id: Optional[int] = None, slot: Optional[str] = None):
    targets = {i for i in (ids or []) if i != sender_id}
    if not targets:
        return
    sender = await (await db.execute("SELECT name FROM users WHERE id = ?", (sender_id,))).fetchone()
    where = "the discussion"
    if game_id:
        g = await (await db.execute("SELECT title, ground_name, game_date FROM games WHERE id = ?", (game_id,))).fetchone()
        if g:
            where = f"{(g['title'] or '').strip() or g['ground_name'] or 'the game'} chat"
    if ground_id and slot:
        gr = await (await db.execute("SELECT name, location FROM grounds WHERE id = ?", (ground_id,))).fetchone()
        if gr:
            where = f"{_ground_label(gr)} · {slot_label(slot)} chat"
        targets = {u for u in targets if (ground_id, slot) in await _chat_rooms(db, u)}
    snippet = text if len(text) <= 80 else text[:77] + "..."
    for uid in targets:
        if await (await db.execute("SELECT 1 FROM users WHERE id = ?", (uid,))).fetchone():
            await create_notification(db, uid, game_id, "mention",
                                      f"{sender['name'] if sender else 'Someone'} mentioned you in {where}: \"{snippet}\"", ref_id=msg_id)


class MediaCommentRequest(BaseModel):
    comment: str
    parent_id: Optional[int] = None


class EmojiReactionRequest(BaseModel):
    target_type: str  # 'message', 'media', 'media_comment'
    target_id: int
    emoji: str


async def _get_reactions(db: aiosqlite.Connection, target_type: str, target_id: int) -> list:
    cursor = await db.execute(
        """SELECT er.emoji, er.user_id, u.name
           FROM emoji_reactions er JOIN users u ON er.user_id = u.id
           WHERE er.target_type = ? AND er.target_id = ?""",
        (target_type, target_id)
    )
    rows = await cursor.fetchall()
    # Group by emoji
    emoji_map: dict[str, list] = {}
    for r in rows:
        emoji = r["emoji"]
        if emoji not in emoji_map:
            emoji_map[emoji] = []
        emoji_map[emoji].append({"user_id": r["user_id"], "name": r["name"]})
    return [{"emoji": k, "users": v, "count": len(v)} for k, v in emoji_map.items()]


# --- Discussion Messages ---

@router.get("/messages")
async def list_messages(
    game_id: Optional[int] = None,
    ground_id: Optional[int] = None,
    slot: Optional[str] = None,
    limit: int = 50,
    offset: int = 0,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """List discussion messages: a ground's group chat (ground_id), one game (game_id), or the general discussion."""
    if ground_id is not None:
        slots = await _room_slots(db, user_id, ground_id, slot)
        cursor = await db.execute(
            f"""SELECT dm.*, u.name as user_name, u.phone as user_phone, u.profile_pic as user_photo
               FROM discussion_messages dm JOIN users u ON dm.user_id = u.id
               WHERE dm.ground_id = ? AND {_in_slots(slots)} AND dm.parent_id IS NULL
               ORDER BY dm.id DESC LIMIT ? OFFSET ?""",
            (ground_id, *slots, min(limit, 200), offset)
        )
    elif game_id is not None:
        await _require_game_chat(db, user_id, game_id)
        cursor = await db.execute(
            """SELECT dm.*, u.name as user_name, u.phone as user_phone
               FROM discussion_messages dm JOIN users u ON dm.user_id = u.id
               WHERE dm.game_id = ? AND dm.parent_id IS NULL
               ORDER BY dm.created_at DESC LIMIT ? OFFSET ?""",
            (game_id, limit, offset)
        )
    else:
        # No chat named: only messages from the slot chats the user is a member of.
        rooms = list(await _chat_rooms(db, user_id))
        if not rooms:
            return []
        cond = " OR ".join("(dm.ground_id = ? AND dm.chat_slot = ?)" for _ in rooms)
        cursor = await db.execute(
            f"""SELECT dm.*, u.name as user_name, u.phone as user_phone
               FROM discussion_messages dm JOIN users u ON dm.user_id = u.id
               WHERE dm.game_id IS NULL AND dm.parent_id IS NULL AND ({cond})
               ORDER BY dm.created_at DESC LIMIT ? OFFSET ?""",
            (*[v for r in rooms for v in r], min(limit, 200), offset)
        )
    messages = await cursor.fetchall()

    result = []
    for msg in messages:
        # Get replies
        reply_cursor = await db.execute(
            """SELECT dm.*, u.name as user_name, u.phone as user_phone
               FROM discussion_messages dm JOIN users u ON dm.user_id = u.id
               WHERE dm.parent_id = ?
               ORDER BY dm.created_at ASC""",
            (msg["id"],)
        )
        replies = await reply_cursor.fetchall()

        reply_list = []
        for r in replies:
            reactions = await _get_reactions(db, "message", r["id"])
            reply_list.append({
                "id": r["id"],
                "user_id": r["user_id"],
                "user_name": r["user_name"],
                "message": r["message"],
                "created_at": r["created_at"],
                "reactions": reactions,
                "media": await _media_brief(db, r["media_id"]),
            })

        reactions = await _get_reactions(db, "message", msg["id"])
        result.append({
            "id": msg["id"],
            "game_id": msg["game_id"],
            "user_id": msg["user_id"],
            "user_name": msg["user_name"],
            "user_photo": msg["user_photo"] if "user_photo" in msg.keys() else "",
            "message": msg["message"],
            "created_at": msg["created_at"],
            "reactions": reactions,
            "media": await _media_brief(db, msg["media_id"]),
            "replies": reply_list,
        })

    return result


async def _check_parent(db: aiosqlite.Connection, parent_id: Optional[int], game_id: Optional[int], room: Optional[tuple]):
    """A reply must be to a message in the same chat."""
    if not parent_id:
        return
    p = await (await db.execute("SELECT game_id, ground_id, chat_slot FROM discussion_messages WHERE id = ?",
                                (parent_id,))).fetchone()
    same = p and ((room and p["game_id"] is None and (p["ground_id"], p["chat_slot"]) == room)
                  or (game_id and p["game_id"] == game_id))
    if not same:
        raise HTTPException(status_code=422, detail="You can only reply to a message in the same chat")


@router.post("/messages")
async def post_message(
    req: PostMessageRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Post a discussion message. game_id=null for general discussion, or set to a game id for game-specific."""
    if not req.message.strip():
        raise HTTPException(status_code=400, detail="Message cannot be empty")
    if req.ground_id is not None:
        slot = req.slot
        if not slot and req.parent_id:
            p = await (await db.execute("SELECT chat_slot FROM discussion_messages WHERE id = ? AND ground_id = ?",
                                        (req.parent_id, req.ground_id))).fetchone()
            slot = p["chat_slot"] if p else None
        room = await _require_room(db, user_id, req.ground_id, slot)
    elif req.game_id is not None:
        await _require_game_chat(db, user_id, req.game_id)
        room = await _room_of_game(db, req.game_id)
    else:
        raise HTTPException(status_code=422, detail="Choose a game, or a ground and slot, to post in")
    await _check_parent(db, req.parent_id, None if req.ground_id is not None else req.game_id, room if req.ground_id is not None else None)

    cursor = await db.execute(
        "INSERT INTO discussion_messages (game_id, user_id, message, parent_id, ground_id, chat_slot) VALUES (?, ?, ?, ?, ?, ?)",
        (None if req.ground_id else req.game_id, user_id, req.message.strip(), req.parent_id,
         room[0] if room else None, room[1] if room else None)
    )
    msg_id = cursor.lastrowid
    if req.ground_id:
        await _set_read(db, user_id, room[0], room[1], msg_id)
    await _notify_mentions(db, user_id, None if req.ground_id else req.game_id, req.message.strip(), req.mention_user_ids, msg_id,
                           ground_id=req.ground_id, slot=room[1] if req.ground_id else None)
    await db.commit()

    # Fetch the created message
    cursor = await db.execute(
        """SELECT dm.*, u.name as user_name FROM discussion_messages dm
           JOIN users u ON dm.user_id = u.id WHERE dm.id = ?""",
        (msg_id,)
    )
    msg = await cursor.fetchone()
    return {
        "id": msg["id"],
        "game_id": msg["game_id"],
        "user_id": msg["user_id"],
        "user_name": msg["user_name"],
        "message": msg["message"],
        "parent_id": msg["parent_id"],
        "created_at": msg["created_at"],
    }


@router.post("/messages/with-media")
async def post_message_with_media(
    file: UploadFile = File(...),
    message: str = Form(""),
    game_id: Optional[int] = Form(None),
    ground_id: Optional[int] = Form(None),
    slot: Optional[str] = Form(None),
    parent_id: Optional[int] = Form(None),
    add_to_gallery: bool = Form(False),
    mention_user_ids: str = Form(""),
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Chat message with a photo/video. add_to_gallery also shows it in the game's Photos & Videos tab."""
    ctype = file.content_type or ""
    ext = os.path.splitext(file.filename or "")[1].lower()
    if ctype.startswith("image/"):
        media_type = "photo"
    elif ctype.startswith("video/"):
        media_type = "video"
    elif ground_id is not None and ext in DOC_EXTS:
        media_type = "doc"
    else:
        raise HTTPException(status_code=400, detail="Attach a photo, video or document (PDF, Word, Excel, PowerPoint, text)")
    if ground_id is not None:
        room = await _require_room(db, user_id, ground_id, slot or None)
        game_id = None
    elif game_id is not None:
        await _require_game_chat(db, user_id, game_id)
        room = await _room_of_game(db, game_id)
    else:
        raise HTTPException(status_code=422, detail="Choose a game, or a ground and slot, to post in")
    await _check_parent(db, parent_id, game_id, room if ground_id is not None else None)
    if add_to_gallery and game_id is None:
        add_to_gallery = False
    gid, chat_slot = room if room else (None, None)
    unique_name, size = await _save_upload(file, media_type)
    cursor = await db.execute(
        """INSERT INTO discussion_media (game_id, user_id, media_type, file_path, file_name, caption, in_gallery, file_size,
                                          ground_id, chat_slot)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (game_id or None, user_id, media_type, unique_name, file.filename or "upload", message.strip()[:200],
         1 if add_to_gallery else 0, size, gid, chat_slot)
    )
    media_id = cursor.lastrowid
    cursor = await db.execute(
        "INSERT INTO discussion_messages (game_id, user_id, message, parent_id, media_id, ground_id, chat_slot) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (game_id, user_id, message.strip(), parent_id, media_id, gid, chat_slot)
    )
    msg_id = cursor.lastrowid
    if ground_id:
        await _set_read(db, user_id, gid, chat_slot, msg_id)
    ids = [int(x) for x in mention_user_ids.split(",") if x.strip().isdigit()]
    await _notify_mentions(db, user_id, game_id, message.strip() or f"[{media_type}]", ids, msg_id,
                           ground_id=ground_id, slot=chat_slot if ground_id else None)
    await db.commit()
    return {"id": msg_id, "media": await _media_brief(db, media_id)}


# --- Media Upload ---

@router.get("/media")
async def list_media(
    game_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """List all media for a game."""
    await _require_game_chat(db, user_id, game_id)
    cursor = await db.execute(
        """SELECT dm.*, u.name as user_name
           FROM discussion_media dm JOIN users u ON dm.user_id = u.id
           WHERE dm.game_id = ? AND dm.in_gallery = 1
           ORDER BY dm.created_at DESC""",
        (game_id,)
    )
    media_rows = await cursor.fetchall()

    result = []
    for m in media_rows:
        # Get comments count
        comment_cursor = await db.execute(
            "SELECT COUNT(*) as cnt FROM media_comments WHERE media_id = ?",
            (m["id"],)
        )
        comment_count = (await comment_cursor.fetchone())["cnt"]

        reactions = await _get_reactions(db, "media", m["id"])
        result.append({
            "id": m["id"],
            "game_id": m["game_id"],
            "user_id": m["user_id"],
            "user_name": m["user_name"],
            "media_type": m["media_type"],
            "file_path": _media_url(m),
            "file_name": m["file_name"],
            "caption": m["caption"],
            "created_at": m["created_at"],
            "comment_count": comment_count,
            "reactions": reactions,
        })

    return result


@router.post("/media/upload")
async def upload_media(
    game_id: int = Form(...),
    caption: str = Form(""),
    media_type: str = Form(...),
    file: UploadFile = File(...),
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Upload a photo or video for a game discussion."""
    if media_type not in ("photo", "video"):
        raise HTTPException(status_code=400, detail="media_type must be 'photo' or 'video'")
    await _require_game_chat(db, user_id, game_id)

    unique_name, size = await _save_upload(file, media_type)

    cursor = await db.execute(
        """INSERT INTO discussion_media (game_id, user_id, media_type, file_path, file_name, caption, file_size)
           VALUES (?, ?, ?, ?, ?, ?, ?)""",
        (game_id, user_id, media_type, unique_name, file.filename or "upload", caption, size)
    )
    media_id = cursor.lastrowid
    await db.commit()

    return {
        "id": media_id,
        "game_id": game_id,
        "media_type": media_type,
        "file_path": f"/api/discussions/media/blob/{unique_name}",
        "file_name": file.filename,
        "caption": caption,
    }


@router.get("/media/file/{media_id}")
async def get_media_file(
    media_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Serve a media file to people in its chat."""
    from fastapi.responses import FileResponse

    media = await _media_or_404(db, media_id)
    await _require_media_access(db, user_id, media)

    file_path = os.path.join(UPLOAD_DIR, media["file_path"])
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="File not found")

    return FileResponse(file_path, filename=media["file_name"])


@router.get("/media/blob/{name}")
async def get_media_blob(name: str, download: bool = False, db: aiosqlite.Connection = Depends(get_db)):
    """Serve a chat file by its random stored name (not guessable, unlike the numeric id)."""
    from fastapi.responses import FileResponse
    media = await (await db.execute("SELECT * FROM discussion_media WHERE file_path = ?", (name,))).fetchone()
    path = os.path.join(UPLOAD_DIR, os.path.basename(name))
    if not media or not os.path.exists(path):
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(path, filename=media["file_name"] or name,
                        content_disposition_type="attachment" if download else "inline")


# --- Group chats (one per ground) ---

@router.get("/groups")
async def list_chat_groups(
    game_id: Optional[int] = None,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """The user's slot chats (ground + weekly game time), with unread counts and the one to open by default."""
    rooms = await _chat_rooms(db, user_id)
    out = []
    for (gid, slot), room in rooms.items():
        last = await (await db.execute(
            """SELECT dm.message, dm.created_at, u.name FROM discussion_messages dm JOIN users u ON u.id = dm.user_id
               WHERE dm.ground_id = ? AND dm.chat_slot = ? ORDER BY dm.id DESC LIMIT 1""", (gid, slot))).fetchone()
        room["unread"] = await _unread(db, user_id, gid, slot)
        room["last_at"] = last["created_at"] if last else ""
        room["last_message"] = f"{last['name'].split(' ')[0]}: {last['message'] or 'Attachment'}" if last else ""
        out.append(room)
    out.sort(key=_room_rank)
    pick = await _room_of_game(db, game_id) if game_id else None
    default = (next((r for r in out if (r["ground_id"], r["slot"]) == pick), None) or (out[0] if out else None))
    rooms_out = [{k: v for k, v in r.items() if k not in ("games", "member")} for r in out]
    grounds: dict = {}
    for r in rooms_out:
        g = grounds.setdefault(r["ground_id"], {"ground_id": r["ground_id"], "name": r["ground_name"], "unread": 0,
                                                "last_message": r["last_message"], "last_at": r["last_at"]})
        g["unread"] += r["unread"]
    return {"rooms": rooms_out, "groups": list(grounds.values()),
            "default": {"ground_id": default["ground_id"], "slot": default["slot"]} if default else None,
            "selected": default["ground_id"] if default else None,
            "is_admin": await _is_admin(db, user_id)}


@router.get("/unread")
async def chat_unread(user_id: int = Depends(get_current_user_id), db: aiosqlite.Connection = Depends(get_db)):
    total = 0
    for gid, slot in await _chat_rooms(db, user_id):
        total += await _unread(db, user_id, gid, slot)
    return {"total": total}


@router.post("/groups/{ground_id}/read")
async def mark_chat_read(ground_id: int, slot: Optional[str] = None, user_id: int = Depends(get_current_user_id),
                         db: aiosqlite.Connection = Depends(get_db)):
    for s in await _room_slots(db, user_id, ground_id, slot):
        top = (await (await db.execute("SELECT COALESCE(MAX(id), 0) AS m FROM discussion_messages WHERE ground_id = ? AND chat_slot = ?",
                                       (ground_id, s))).fetchone())["m"]
        await _set_read(db, user_id, ground_id, s, top)
    await db.commit()
    return {"status": "ok"}


@router.get("/groups/{ground_id}/members")
async def chat_members(ground_id: int, slot: Optional[str] = None, user_id: int = Depends(get_current_user_id),
                       db: aiosqlite.Connection = Depends(get_db)):
    """People in the slot (for @mentions): its players, nominees and wait-list of the last SLOT_MEMBER_DAYS days or upcoming."""
    slots = await _room_slots(db, user_id, ground_id, slot)
    cutoff = (_local_now() - timedelta(days=SLOT_MEMBER_DAYS)).strftime("%Y-%m-%d")
    rows = await (await db.execute(
        f"""SELECT DISTINCT u.id, COALESCE(NULLIF(u.display_name, ''), u.name) AS name
            FROM users u JOIN game_players gp ON gp.user_id = u.id JOIN games g ON g.id = gp.game_id
            JOIN grounds gr ON gr.id = ? AND ({GROUND_JOIN.format(g='g')})
            WHERE {_in_slots(slots, SLOT_SQL.format(g='g'))} AND g.game_date >= ?
            ORDER BY name LIMIT 1000""", (ground_id, *slots, cutoff))).fetchall()
    return [{"id": r["id"], "name": r["name"]} for r in rows]


@router.get("/groups/{ground_id}/files")
async def chat_files(ground_id: int, kind: str = "media", slot: Optional[str] = None,
                     user_id: int = Depends(get_current_user_id), db: aiosqlite.Connection = Depends(get_db)):
    """Every photo/video (kind=media) or document (kind=doc) ever shared in the slot's chat, newest first."""
    slots = await _room_slots(db, user_id, ground_id, slot)
    types = ("doc",) if kind == "doc" else ("photo", "video")
    rows = await (await db.execute(
        f"""SELECT dm.*, u.name AS user_name FROM discussion_media dm JOIN users u ON u.id = dm.user_id
            WHERE dm.ground_id = ? AND {_in_slots(slots)} AND dm.media_type IN ({','.join('?' * len(types))})
            ORDER BY dm.id DESC""",
        (ground_id, *slots, *types))).fetchall()
    return [{"id": m["id"], "media_type": m["media_type"], "file_path": _media_url(m), "file_name": m["file_name"],
             "file_size": _file_size(m), "caption": m["caption"], "user_id": m["user_id"], "user_name": m["user_name"],
             "created_at": m["created_at"]} for m in rows]


@router.post("/groups/{ground_id}/delete-range")
async def delete_chat_range(ground_id: int, req: DeleteRangeRequest, slot: Optional[str] = None,
                            user_id: int = Depends(get_current_user_id), db: aiosqlite.Connection = Depends(get_db)):
    """Admins: permanently delete a slot chat's messages and files from from_date to to_date (inclusive, local dates)."""
    await _require_admin(db, user_id)
    slots = await _room_slots(db, user_id, ground_id, slot)
    start, end = _local_day_to_utc(req.from_date), _local_day_to_utc(req.to_date, 1)
    if start >= end:
        raise HTTPException(status_code=400, detail="The end date must be on or after the start date")
    deleted_messages = deleted_media = 0
    for r in await (await db.execute(
            f"SELECT id FROM discussion_media dm WHERE ground_id = ? AND {_in_slots(slots)} AND created_at >= ? AND created_at < ?",
            (ground_id, *slots, start, end))).fetchall():
        await db.execute("DELETE FROM discussion_messages WHERE media_id = ? AND message = ''", (r["id"],))
        await _delete_media(db, r["id"])
        deleted_media += 1
    for r in await (await db.execute(
            f"""SELECT id FROM discussion_messages dm WHERE ground_id = ? AND {_in_slots(slots)} AND created_at >= ? AND created_at < ?
                ORDER BY parent_id IS NULL""", (ground_id, *slots, start, end))).fetchall():
        if await (await db.execute("SELECT 1 FROM discussion_messages WHERE id = ?", (r["id"],))).fetchone():
            await _delete_message(db, r["id"])
            deleted_messages += 1
    await db.commit()
    return {"deleted_messages": deleted_messages, "deleted_media": deleted_media}


# --- Media Comments ---

@router.get("/media/{media_id}/comments")
async def list_media_comments(
    media_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """List all comments on a media item."""
    await _require_media_access(db, user_id, await _media_or_404(db, media_id))
    cursor = await db.execute(
        """SELECT mc.*, u.name as user_name
           FROM media_comments mc JOIN users u ON mc.user_id = u.id
           WHERE mc.media_id = ? AND mc.parent_id IS NULL
           ORDER BY mc.created_at ASC""",
        (media_id,)
    )
    comments = await cursor.fetchall()

    result = []
    for c in comments:
        # Get replies
        reply_cursor = await db.execute(
            """SELECT mc.*, u.name as user_name
               FROM media_comments mc JOIN users u ON mc.user_id = u.id
               WHERE mc.parent_id = ?
               ORDER BY mc.created_at ASC""",
            (c["id"],)
        )
        replies_rows = await reply_cursor.fetchall()

        reply_list = []
        for r in replies_rows:
            reactions = await _get_reactions(db, "media_comment", r["id"])
            reply_list.append({
                "id": r["id"],
                "user_id": r["user_id"],
                "user_name": r["user_name"],
                "comment": r["comment"],
                "created_at": r["created_at"],
                "reactions": reactions,
            })

        reactions = await _get_reactions(db, "media_comment", c["id"])
        result.append({
            "id": c["id"],
            "media_id": c["media_id"],
            "user_id": c["user_id"],
            "user_name": c["user_name"],
            "comment": c["comment"],
            "created_at": c["created_at"],
            "reactions": reactions,
            "replies": reply_list,
        })

    return result


@router.post("/media/{media_id}/comments")
async def post_media_comment(
    media_id: int,
    req: MediaCommentRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Add a comment to a media item."""
    if not req.comment.strip():
        raise HTTPException(status_code=400, detail="Comment cannot be empty")

    await _require_media_access(db, user_id, await _media_or_404(db, media_id))

    cursor = await db.execute(
        "INSERT INTO media_comments (media_id, user_id, comment, parent_id) VALUES (?, ?, ?, ?)",
        (media_id, user_id, req.comment.strip(), req.parent_id)
    )
    comment_id = cursor.lastrowid
    await db.commit()

    cursor = await db.execute(
        """SELECT mc.*, u.name as user_name FROM media_comments mc
           JOIN users u ON mc.user_id = u.id WHERE mc.id = ?""",
        (comment_id,)
    )
    c = await cursor.fetchone()
    return {
        "id": c["id"],
        "media_id": c["media_id"],
        "user_id": c["user_id"],
        "user_name": c["user_name"],
        "comment": c["comment"],
        "parent_id": c["parent_id"],
        "created_at": c["created_at"],
    }


# --- Emoji Reactions ---

async def _require_target_access(db: aiosqlite.Connection, user_id: int, target_type: str, target_id: int):
    if target_type == "message":
        row = await (await db.execute("SELECT game_id, ground_id, chat_slot FROM discussion_messages WHERE id = ?",
                                      (target_id,))).fetchone()
    else:
        media_id = target_id
        if target_type == "media_comment":
            c = await (await db.execute("SELECT media_id FROM media_comments WHERE id = ?", (target_id,))).fetchone()
            media_id = c["media_id"] if c else None
        row = await (await db.execute("SELECT game_id, ground_id, chat_slot FROM discussion_media WHERE id = ?",
                                      (media_id,))).fetchone() if media_id else None
    if not row:
        raise HTTPException(status_code=404, detail="Not found")
    if not await _can_see(db, user_id, row["ground_id"], row["chat_slot"], row["game_id"]):
        raise HTTPException(status_code=403, detail="You are not in this chat")

@router.post("/reactions")
async def toggle_reaction(
    req: EmojiReactionRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Toggle an emoji reaction on a message, media, or media comment."""
    if req.target_type not in ("message", "media", "media_comment"):
        raise HTTPException(status_code=400, detail="Invalid target_type")
    await _require_target_access(db, user_id, req.target_type, req.target_id)

    # Check if reaction already exists - toggle off
    cursor = await db.execute(
        """SELECT id FROM emoji_reactions
           WHERE target_type = ? AND target_id = ? AND user_id = ? AND emoji = ?""",
        (req.target_type, req.target_id, user_id, req.emoji)
    )
    existing = await cursor.fetchone()

    if existing:
        await db.execute("DELETE FROM emoji_reactions WHERE id = ?", (existing["id"],))
        await db.commit()
        return {"action": "removed", "emoji": req.emoji}
    else:
        await db.execute(
            "INSERT INTO emoji_reactions (target_type, target_id, user_id, emoji) VALUES (?, ?, ?, ?)",
            (req.target_type, req.target_id, user_id, req.emoji)
        )
        await db.commit()
        return {"action": "added", "emoji": req.emoji}


@router.delete("/messages/{message_id}")
async def delete_message(
    message_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Delete a message permanently: the author, or an admin / super admin / the game's moderator."""
    cursor = await db.execute("SELECT * FROM discussion_messages WHERE id = ?", (message_id,))
    msg = await cursor.fetchone()
    if not msg:
        raise HTTPException(status_code=404, detail="Message not found")
    if msg["user_id"] != user_id and not await _is_staff(db, user_id, msg["game_id"]):
        raise HTTPException(status_code=403, detail="Only the author, a moderator or an admin can delete this message")
    await _delete_message(db, message_id)
    await db.commit()
    return {"status": "deleted"}


async def _media_or_404(db: aiosqlite.Connection, media_id: int):
    m = await (await db.execute("SELECT * FROM discussion_media WHERE id = ?", (media_id,))).fetchone()
    if not m:
        raise HTTPException(status_code=404, detail="Media not found")
    return m


@router.delete("/media/{media_id}")
async def delete_media(
    media_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    m = await _media_or_404(db, media_id)
    if m["user_id"] != user_id and not await _is_staff(db, user_id, m["game_id"] or None):
        raise HTTPException(status_code=403, detail="Only the uploader, a moderator or an admin can delete this")
    await db.execute("DELETE FROM discussion_messages WHERE media_id = ? AND message = ''", (media_id,))
    await _delete_media(db, media_id)
    await db.commit()
    return {"status": "deleted"}


@router.put("/media/{media_id}/gallery")
async def set_media_gallery(
    media_id: int,
    req: GalleryRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    m = await _media_or_404(db, media_id)
    if not m["game_id"]:
        raise HTTPException(status_code=400, detail="Only game chats have an images section")
    if m["user_id"] != user_id and not await _is_staff(db, user_id, m["game_id"]):
        raise HTTPException(status_code=403, detail="Only the uploader, a moderator or an admin can change this")
    await db.execute("UPDATE discussion_media SET in_gallery = ? WHERE id = ?", (1 if req.in_gallery else 0, media_id))
    await db.commit()
    return await _media_brief(db, media_id)


# --- Storage clean-up (admins) ---

@router.get("/storage")
async def storage_usage(
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    await _require_admin(db, user_id)
    media = await (await db.execute(
        """SELECT dm.*, u.name AS user_name, g.title AS game_title, g.game_date
           FROM discussion_media dm JOIN users u ON u.id = dm.user_id
           LEFT JOIN games g ON g.id = dm.game_id ORDER BY dm.created_at ASC"""
    )).fetchall()
    msgs = await (await db.execute(
        """SELECT dm.game_id, COUNT(*) AS cnt, MIN(dm.created_at) AS oldest, g.title AS game_title, g.game_date
           FROM discussion_messages dm LEFT JOIN games g ON g.id = dm.game_id GROUP BY dm.game_id"""
    )).fetchall()
    games: dict = {}
    for r in msgs:
        key = r["game_id"] or 0
        games[key] = {"game_id": key or None, "title": r["game_title"] or "General discussion", "game_date": r["game_date"],
                      "messages": r["cnt"], "media": 0, "bytes": 0, "oldest": r["oldest"]}
    items = []
    for m in media:
        size = _file_size(m)
        key = m["game_id"] or 0
        g = games.setdefault(key, {"game_id": key or None, "title": m["game_title"] or "General discussion",
                                   "game_date": m["game_date"], "messages": 0, "media": 0, "bytes": 0, "oldest": m["created_at"]})
        g["media"] += 1
        g["bytes"] += size
        if m["created_at"] and (not g["oldest"] or m["created_at"] < g["oldest"]):
            g["oldest"] = m["created_at"]
        items.append({"id": m["id"], "media_type": m["media_type"], "bytes": size, "created_at": m["created_at"],
                      "user_name": m["user_name"], "game_title": g["title"], "game_date": m["game_date"],
                      "in_gallery": bool(m["in_gallery"]), "file_path": f"/api/discussions/media/file/{m['id']}"})
    return {
        "messages": sum(g["messages"] for g in games.values()),
        "media": len(items),
        "bytes": sum(i["bytes"] for i in items),
        "games": sorted(games.values(), key=lambda g: g["oldest"] or ""),
        "items": items,
    }


@router.post("/cleanup")
async def cleanup_discussions(
    req: CleanupRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Permanently delete chats and/or photos/videos older than N days, or for one game."""
    await _require_admin(db, user_id)
    if req.what not in ("all", "messages", "media"):
        raise HTTPException(status_code=400, detail="what must be all, messages or media")
    if req.older_than_days is None and req.game_id is None:
        raise HTTPException(status_code=400, detail="Pick an age or a game")
    conds, params = [], []
    if req.older_than_days is not None:
        if req.older_than_days < 0:
            raise HTTPException(status_code=400, detail="older_than_days must be 0 or more")
        conds.append("created_at < datetime('now', ?)")
        params.append(f"-{int(req.older_than_days)} days")
    if req.game_id is not None:
        conds.append("COALESCE(game_id, 0) = ?")
        params.append(req.game_id)
    where = " AND ".join(conds)
    deleted_messages = deleted_media = freed = 0
    if req.what in ("all", "media"):
        for r in await (await db.execute(f"SELECT id FROM discussion_media WHERE {where}", params)).fetchall():
            await db.execute("DELETE FROM discussion_messages WHERE media_id = ? AND message = ''", (r["id"],))
            freed += await _delete_media(db, r["id"])
            deleted_media += 1
    if req.what in ("all", "messages"):
        rows = await (await db.execute(f"SELECT id FROM discussion_messages WHERE {where} AND parent_id IS NULL", params)).fetchall()
        for r in rows:
            freed += await _delete_message(db, r["id"])
            deleted_messages += 1
        await db.execute(f"DELETE FROM discussion_messages WHERE {where}", params)
    await db.commit()
    return {"deleted_messages": deleted_messages, "deleted_media": deleted_media, "freed_bytes": freed}
