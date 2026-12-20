from typing import Optional
import re
import aiosqlite
import os
import json as _json

DATABASE_PATH = os.environ.get("DATABASE_PATH", "/data/app.db")
SEED_MODE = os.environ.get("SEED_MODE", "")  # "production" to seed admin+test users, "" for no auto-seed

# Fallback for local development: if the parent directory doesn't exist, use a
# path relative to this package.  os.path.dirname("app.db") returns "" which
# makes os.path.exists("") return False — the fallback still applies correctly.
_db_dir = os.path.dirname(DATABASE_PATH)
if _db_dir and not os.path.exists(_db_dir):
    DATABASE_PATH = os.path.join(os.path.dirname(__file__), "..", "app.db")
elif not _db_dir:
    # Bare filename like "app.db" — resolve relative to project root
    DATABASE_PATH = os.path.join(os.path.dirname(__file__), "..", DATABASE_PATH)


async def get_db():
    db = await aiosqlite.connect(DATABASE_PATH)
    db.row_factory = aiosqlite.Row
    await db.execute("PRAGMA journal_mode=WAL")
    await db.execute("PRAGMA foreign_keys=ON")
    try:
        yield db
    finally:
        await db.close()


async def get_app_setting(db: aiosqlite.Connection, key: str, default: str = '') -> str:
    cursor = await db.execute("SELECT value FROM app_settings WHERE key = ?", (key,))
    row = await cursor.fetchone()
    return row["value"] if row else default


async def set_app_setting(db: aiosqlite.Connection, key: str, value: str) -> None:
    await db.execute(
        "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (key, value),
    )
    await db.commit()


async def sport_early_access(db: aiosqlite.Connection) -> dict:
    """Sports an admin has opened to chosen players before making them public: {sport: [user ids]}."""
    import json
    try:
        data = json.loads(await get_app_setting(db, 'sport_early_access', '{}') or '{}')
    except ValueError:
        return {}
    return {str(k).lower(): [int(x) for x in v] for k, v in data.items() if isinstance(v, list)}


async def public_sports(db: aiosqlite.Connection) -> list:
    return [s.strip().lower() for s in (await get_app_setting(db, 'enabled_sports', 'soccer')).split(',') if s.strip()] or ['soccer']


async def visible_sports(db: aiosqlite.Connection, user_id: Optional[int]) -> list:
    """Public sports plus any the user has early access to."""
    sports = await public_sports(db)
    for sport, ids in (await sport_early_access(db)).items():
        if user_id in ids and sport not in sports:
            sports.append(sport)
    return sports


async def _migrate_user_country_codes(db: aiosqlite.Connection):
    """Phone numbers are stored without the country code; the code lives in users.country_code (India by default)."""
    import re
    import sqlite3
    from .phone_utils import split_phone
    cols = [r[1] for r in await (await db.execute("PRAGMA table_info(users)")).fetchall()]
    if "country_code" not in cols:
        await db.execute("ALTER TABLE users ADD COLUMN country_code TEXT NOT NULL DEFAULT '91'")
    row = await (await db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'")).fetchone()
    if row and "phone TEXT NOT NULL UNIQUE" in row[0]:
        # The same number may exist in two countries, so uniqueness moves to (country_code, phone).
        cols = [r[1] for r in await (await db.execute("PRAGMA table_info(users)")).fetchall()]
        new_sql = row[0].replace("phone TEXT NOT NULL UNIQUE", "phone TEXT NOT NULL", 1)
        new_sql = re.sub(r'CREATE TABLE\s+"?users"?', "CREATE TABLE users_new", new_sql, count=1)
        col_list = ", ".join(f'"{c}"' for c in cols)
        await db.commit()
        await db.execute("PRAGMA foreign_keys=OFF")
        await db.execute(new_sql)
        await db.execute(f"INSERT INTO users_new ({col_list}) SELECT {col_list} FROM users")
        await db.execute("DROP TABLE users")
        await db.execute("ALTER TABLE users_new RENAME TO users")
        await db.commit()
        await db.execute("PRAGMA foreign_keys=ON")
    await db.execute("CREATE UNIQUE INDEX IF NOT EXISTS ux_users_cc_phone ON users(country_code, phone)")
    rows = await (await db.execute("SELECT id, phone, country_code FROM users")).fetchall()
    for r in rows:
        p = r["phone"] or ""
        if not (re.fullmatch(r"91\d{10}", p) or p.startswith("+")):
            continue
        cc, national = split_phone(p if p.startswith("+") else "+" + p, r["country_code"])
        try:
            await db.execute("UPDATE users SET phone = ?, country_code = ? WHERE id = ?", (national, cc, r["id"]))
        except sqlite3.IntegrityError:
            pass  # a duplicate account already holds this number


async def _migrate_group_chat(db: aiosqlite.Connection):
    """Chats belong to a ground: add ground_id, move old game chats/photos to their ground, allow documents."""
    for sql in ("ALTER TABLE discussion_messages ADD COLUMN ground_id INTEGER",
                "ALTER TABLE discussion_media ADD COLUMN ground_id INTEGER",
                "ALTER TABLE discussion_messages ADD COLUMN chat_slot TEXT",
                "ALTER TABLE discussion_media ADD COLUMN chat_slot TEXT"):
        try:
            await db.execute(sql)
        except Exception:
            pass
    row = await (await db.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'discussion_media'")).fetchone()
    if row and ("CHECK(media_type IN ('photo', 'video'))" in row["sql"] or "game_id INTEGER NOT NULL" in row["sql"]):
        cols = ", ".join(r["name"] for r in await (await db.execute("PRAGMA table_info(discussion_media)")).fetchall())
        new_sql = re.sub(r'^CREATE TABLE\s+"?discussion_media"?', "CREATE TABLE discussion_media_new",
                         row["sql"].replace(" CHECK(media_type IN ('photo', 'video'))", "")
                         .replace("game_id INTEGER NOT NULL", "game_id INTEGER", 1))
        await db.commit()
        await db.execute("PRAGMA foreign_keys=OFF")
        await db.execute("DROP TABLE IF EXISTS discussion_media_new")
        await db.execute(new_sql)
        await db.execute(f"INSERT INTO discussion_media_new ({cols}) SELECT {cols} FROM discussion_media")
        await db.execute("UPDATE discussion_media_new SET game_id = NULL WHERE game_id = 0")
        await db.execute("DROP TABLE discussion_media")
        await db.execute("ALTER TABLE discussion_media_new RENAME TO discussion_media")
        await db.commit()
        await db.execute("PRAGMA foreign_keys=ON")
    ground_of_game = """(SELECT gr.id FROM games g JOIN grounds gr
                          ON g.ground_name = gr.location || ' - ' || gr.name OR g.ground_name = gr.name
                          WHERE g.id = {t}.game_id ORDER BY gr.id LIMIT 1)"""
    for t in ("discussion_messages", "discussion_media"):
        await db.execute(f"UPDATE {t} SET ground_id = {ground_of_game.format(t=t)} WHERE ground_id IS NULL AND game_id")
        await db.execute(f"""UPDATE {t} SET chat_slot = (SELECT strftime('%w', g.game_date) || '|' || substr(g.game_time, 1, 5)
                                  || '|' || g.duration_minutes FROM games g WHERE g.id = {t}.game_id)
                            WHERE chat_slot IS NULL AND game_id""")
    if not await get_app_setting(db, "chat_read_baseline"):
        top = await (await db.execute("SELECT COALESCE(MAX(id), 0) AS m FROM discussion_messages")).fetchone()
        await set_app_setting(db, "chat_read_baseline", str(top["m"]))
    await db.commit()


async def init_db():
    db = await aiosqlite.connect(DATABASE_PATH)
    db.row_factory = aiosqlite.Row
    await db.execute("PRAGMA journal_mode=WAL")
    await db.execute("PRAGMA foreign_keys=ON")

    await db.executescript("""
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_code TEXT NOT NULL DEFAULT '',
            first_name TEXT NOT NULL DEFAULT '',
            last_name TEXT NOT NULL DEFAULT '',
            name TEXT NOT NULL DEFAULT '',
            phone TEXT NOT NULL UNIQUE,
            email TEXT,
            password_hash TEXT,
            notification_preference TEXT NOT NULL DEFAULT 'whatsapp',
            sports TEXT NOT NULL DEFAULT '',
            locations TEXT NOT NULL DEFAULT '',
            sport_positions TEXT NOT NULL DEFAULT '',
            profile_pic TEXT NOT NULL DEFAULT '',
            google_id TEXT,
            otp_code TEXT,
            otp_expires_at TIMESTAMP,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS user_roles (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('admin', 'ground_admin', 'ground_management', 'moderator', 'payment_receiver', 'user', 'readonly')),
            FOREIGN KEY (user_id) REFERENCES users(id),
            UNIQUE(user_id, role)
        );

        CREATE TABLE IF NOT EXISTS games (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            game_code TEXT NOT NULL DEFAULT '',
            sport_type TEXT NOT NULL,
            ground_name TEXT NOT NULL,
            game_date TEXT NOT NULL,
            game_time TEXT NOT NULL,
            max_players INTEGER NOT NULL,
            cost_per_person REAL NOT NULL,
            ground_cost REAL NOT NULL DEFAULT 0,
            payment_timing TEXT NOT NULL DEFAULT 'after',
            status TEXT NOT NULL DEFAULT 'draft',
            payee_user_id INTEGER,
            quit_penalty_hours INTEGER NOT NULL DEFAULT 0,
            note_before_players TEXT,
            note_after_players TEXT,
            voting_token TEXT,
            created_by INTEGER NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (created_by) REFERENCES users(id),
            FOREIGN KEY (payee_user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS game_players (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            game_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'selected',
            position TEXT NOT NULL DEFAULT '',
            nominated_by INTEGER,
            team_id INTEGER,
            payment_confirmed INTEGER NOT NULL DEFAULT 0,
            played INTEGER NOT NULL DEFAULT 0,
            joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (game_id) REFERENCES games(id),
            FOREIGN KEY (user_id) REFERENCES users(id),
            FOREIGN KEY (nominated_by) REFERENCES users(id),
            UNIQUE(game_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS payments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            game_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            amount REAL NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'paid')),
            paid_at TIMESTAMP,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (game_id) REFERENCES games(id),
            FOREIGN KEY (user_id) REFERENCES users(id),
            UNIQUE(game_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS potd_votes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            game_id INTEGER NOT NULL,
            voter_id INTEGER NOT NULL,
            player_id INTEGER NOT NULL,
            preference INTEGER NOT NULL DEFAULT 1,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (game_id) REFERENCES games(id),
            FOREIGN KEY (voter_id) REFERENCES users(id),
            FOREIGN KEY (player_id) REFERENCES users(id),
            UNIQUE(game_id, voter_id, preference)
        );

        CREATE TABLE IF NOT EXISTS notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            game_id INTEGER,
            type TEXT NOT NULL,
            message TEXT NOT NULL,
            is_read INTEGER NOT NULL DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id),
            FOREIGN KEY (game_id) REFERENCES games(id)
        );

        CREATE TABLE IF NOT EXISTS game_notes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            game_id INTEGER NOT NULL,
            note TEXT NOT NULL,
            created_by INTEGER NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (game_id) REFERENCES games(id),
            FOREIGN KEY (created_by) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS goal_times (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            game_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            own_goal INTEGER NOT NULL DEFAULT 0,
            scored_at TEXT NOT NULL,
            FOREIGN KEY (game_id) REFERENCES games(id),
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS push_tokens (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            token TEXT NOT NULL UNIQUE,
            platform TEXT NOT NULL DEFAULT '',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS moderator_preferences (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sport_type TEXT NOT NULL UNIQUE,
            default_max_players INTEGER NOT NULL DEFAULT 10
        );

        CREATE TABLE IF NOT EXISTS game_teams (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            game_id INTEGER NOT NULL,
            team_name TEXT NOT NULL,
            team_order INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY (game_id) REFERENCES games(id)
        );

        CREATE TABLE IF NOT EXISTS locations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            created_by INTEGER,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (created_by) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS grounds (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            location TEXT NOT NULL,
            ground_code TEXT NOT NULL DEFAULT '',
            created_by INTEGER,
            is_approved INTEGER NOT NULL DEFAULT 1,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (created_by) REFERENCES users(id),
            UNIQUE(name, location)
        );

        CREATE TABLE IF NOT EXISTS moderator_locations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            location TEXT NOT NULL,
            ground_name TEXT NOT NULL DEFAULT '',
            sport_type TEXT NOT NULL DEFAULT '',
            FOREIGN KEY (user_id) REFERENCES users(id),
            UNIQUE(user_id, location, ground_name, sport_type)
        );

        CREATE TABLE IF NOT EXISTS payment_settlements (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            game_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            moderator_id INTEGER NOT NULL,
            comment TEXT NOT NULL DEFAULT '',
            action_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (game_id) REFERENCES games(id),
            FOREIGN KEY (user_id) REFERENCES users(id),
            FOREIGN KEY (moderator_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS discussion_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            game_id INTEGER,
            user_id INTEGER NOT NULL,
            message TEXT NOT NULL DEFAULT '',
            parent_id INTEGER,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (game_id) REFERENCES games(id),
            FOREIGN KEY (user_id) REFERENCES users(id),
            FOREIGN KEY (parent_id) REFERENCES discussion_messages(id)
        );

        CREATE TABLE IF NOT EXISTS discussion_media (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            game_id INTEGER,
            user_id INTEGER NOT NULL,
            media_type TEXT NOT NULL,
            file_path TEXT NOT NULL,
            file_name TEXT NOT NULL DEFAULT '',
            caption TEXT NOT NULL DEFAULT '',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (game_id) REFERENCES games(id),
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS chat_reads (
            user_id INTEGER NOT NULL,
            ground_id INTEGER NOT NULL,
            last_read_id INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (user_id, ground_id)
        );

        CREATE TABLE IF NOT EXISTS slot_subscriptions (
            user_id INTEGER NOT NULL,
            ground_id INTEGER NOT NULL,
            slot TEXT NOT NULL,
            left_at TIMESTAMP,
            member_role TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (user_id, ground_id, slot)
        );

        CREATE TABLE IF NOT EXISTS chat_slot_reads (
            user_id INTEGER NOT NULL,
            ground_id INTEGER NOT NULL,
            slot TEXT NOT NULL,
            last_read_id INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (user_id, ground_id, slot)
        );

        CREATE TABLE IF NOT EXISTS media_comments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            media_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            comment TEXT NOT NULL,
            parent_id INTEGER,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (media_id) REFERENCES discussion_media(id),
            FOREIGN KEY (user_id) REFERENCES users(id),
            FOREIGN KEY (parent_id) REFERENCES media_comments(id)
        );

        CREATE TABLE IF NOT EXISTS emoji_reactions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            target_type TEXT NOT NULL CHECK(target_type IN ('message', 'media', 'media_comment')),
            target_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            emoji TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id),
            UNIQUE(target_type, target_id, user_id, emoji)
        );

        CREATE TABLE IF NOT EXISTS ground_management_assignments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            ground_id INTEGER NOT NULL,
            assigned_by INTEGER NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id),
            FOREIGN KEY (ground_id) REFERENCES grounds(id),
            FOREIGN KEY (assigned_by) REFERENCES users(id),
            UNIQUE(user_id, ground_id)
        );

        CREATE TABLE IF NOT EXISTS ground_admin_assignments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            ground_id INTEGER NOT NULL,
            assigned_by INTEGER NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id),
            FOREIGN KEY (ground_id) REFERENCES grounds(id),
            FOREIGN KEY (assigned_by) REFERENCES users(id),
            UNIQUE(user_id, ground_id)
        );

        CREATE TABLE IF NOT EXISTS game_scores (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            game_id INTEGER NOT NULL UNIQUE,
            team_a_id INTEGER,
            team_a_score INTEGER NOT NULL DEFAULT 0,
            team_b_id INTEGER,
            team_b_score INTEGER NOT NULL DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (game_id) REFERENCES games(id),
            FOREIGN KEY (team_a_id) REFERENCES game_teams(id),
            FOREIGN KEY (team_b_id) REFERENCES game_teams(id)
        );

        CREATE TABLE IF NOT EXISTS goal_scorers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            game_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            goals INTEGER NOT NULL DEFAULT 1,
            own_goals INTEGER NOT NULL DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (game_id) REFERENCES games(id),
            FOREIGN KEY (user_id) REFERENCES users(id),
            UNIQUE(game_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS ground_join_requests (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            ground_id INTEGER NOT NULL,
            sports TEXT NOT NULL DEFAULT '',
            message TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected')),
            assigned_role TEXT NOT NULL DEFAULT 'user' CHECK(assigned_role IN ('user', 'readonly')),
            reviewed_by INTEGER,
            reviewed_at TIMESTAMP,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id),
            FOREIGN KEY (ground_id) REFERENCES grounds(id),
            FOREIGN KEY (reviewed_by) REFERENCES users(id),
            UNIQUE(user_id, ground_id)
        );

        CREATE TABLE IF NOT EXISTS ground_members (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            ground_id INTEGER NOT NULL,
            role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user', 'readonly')),
            max_nominations INTEGER NOT NULL DEFAULT 0,
            added_by INTEGER,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id),
            FOREIGN KEY (ground_id) REFERENCES grounds(id),
            FOREIGN KEY (added_by) REFERENCES users(id),
            UNIQUE(user_id, ground_id)
        );

        CREATE TABLE IF NOT EXISTS ground_photos (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ground_id INTEGER NOT NULL,
            filename TEXT NOT NULL,
            caption TEXT NOT NULL DEFAULT '',
            is_main INTEGER NOT NULL DEFAULT 0,
            uploaded_by INTEGER NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (ground_id) REFERENCES grounds(id),
            FOREIGN KEY (uploaded_by) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS notification_settings (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL UNIQUE,
            voting_started INTEGER NOT NULL DEFAULT 1,
            game_cancelled INTEGER NOT NULL DEFAULT 1,
            game_completed_vote INTEGER NOT NULL DEFAULT 1,
            potd_announced INTEGER NOT NULL DEFAULT 1,
            potd_congrats_delay_hours INTEGER NOT NULL DEFAULT 24,
            vacation_start TEXT,
            vacation_end TEXT,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS ground_alert_pauses (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            ground_id INTEGER NOT NULL,
            sport_type TEXT NOT NULL DEFAULT '',
            paused INTEGER NOT NULL DEFAULT 1,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id),
            FOREIGN KEY (ground_id) REFERENCES grounds(id),
            UNIQUE(user_id, ground_id, sport_type)
        );

        CREATE TABLE IF NOT EXISTS moderator_alert_overrides (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            ground_id INTEGER NOT NULL,
            set_by INTEGER NOT NULL,
            payment_overdue_enabled INTEGER NOT NULL DEFAULT 1,
            payment_reminder_enabled INTEGER NOT NULL DEFAULT 1,
            nomination_payment_alert INTEGER NOT NULL DEFAULT 1,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id),
            FOREIGN KEY (ground_id) REFERENCES grounds(id),
            FOREIGN KEY (set_by) REFERENCES users(id),
            UNIQUE(user_id, ground_id)
        );

        CREATE TABLE IF NOT EXISTS payment_reminders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            game_id INTEGER NOT NULL,
            reminder_count INTEGER NOT NULL DEFAULT 0,
            last_reminded_at TIMESTAMP,
            moderator_alerted INTEGER NOT NULL DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id),
            FOREIGN KEY (game_id) REFERENCES games(id),
            UNIQUE(user_id, game_id)
        );

        CREATE TABLE IF NOT EXISTS user_photos (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            filename TEXT NOT NULL,
            purpose TEXT NOT NULL DEFAULT 'profile' CHECK(purpose IN ('profile', 'soccer', 'cricket', 'badminton', 'basketball', 'hockey')),
            caption TEXT NOT NULL DEFAULT '',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS blocked_ground_users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            ground_id INTEGER NOT NULL,
            reason TEXT NOT NULL DEFAULT '',
            blocked_by INTEGER NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id),
            FOREIGN KEY (ground_id) REFERENCES grounds(id),
            FOREIGN KEY (blocked_by) REFERENCES users(id),
            UNIQUE(user_id, ground_id)
        );

        CREATE TABLE IF NOT EXISTS role_theme_settings (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            role TEXT NOT NULL UNIQUE,
            primary_color TEXT NOT NULL DEFAULT '#16a34a',
            header_bg TEXT NOT NULL DEFAULT '#16a34a',
            button_bg TEXT NOT NULL DEFAULT '#16a34a',
            button_hover TEXT NOT NULL DEFAULT '#15803d',
            accent_color TEXT NOT NULL DEFAULT '#16a34a',
            updated_by INTEGER,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (updated_by) REFERENCES users(id)
        );
    """)

    # Migration: add columns if they don't exist (for existing databases)
    migrations = [
        "ALTER TABLE users ADD COLUMN first_name TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE users ADD COLUMN last_name TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE users ADD COLUMN sports TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE notifications ADD COLUMN ref_id INTEGER",
        """CREATE TABLE IF NOT EXISTS impersonation_grants (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            target_user_id INTEGER NOT NULL,
            granted_by INTEGER,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(user_id, target_user_id)
        )""",
        """CREATE TABLE IF NOT EXISTS impersonation_sessions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            impersonator_id INTEGER NOT NULL,
            target_user_id INTEGER NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            revoked_at TIMESTAMP
        )""",
        "ALTER TABLE users ADD COLUMN locations TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE users ADD COLUMN sport_positions TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE users ADD COLUMN google_id TEXT",
        "ALTER TABLE users ADD COLUMN apple_id TEXT",
        "ALTER TABLE users ADD COLUMN otp_code TEXT",
        "ALTER TABLE users ADD COLUMN otp_expires_at TIMESTAMP",
        "ALTER TABLE games ADD COLUMN quit_penalty_hours INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE game_players ADD COLUMN position TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE game_players ADD COLUMN team_id INTEGER",
        "ALTER TABLE game_teams ADD COLUMN jersey_color TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE discussion_messages ADD COLUMN media_id INTEGER",
        "ALTER TABLE discussion_media ADD COLUMN in_gallery INTEGER NOT NULL DEFAULT 1",
        "ALTER TABLE discussion_media ADD COLUMN file_size INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE game_players ADD COLUMN payment_confirmed INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE users ADD COLUMN currency TEXT NOT NULL DEFAULT 'Rs'",
        "ALTER TABLE users ADD COLUMN phone_verified INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE games ADD COLUMN duration_minutes INTEGER NOT NULL DEFAULT 90",
        "ALTER TABLE moderator_locations ADD COLUMN sport_type TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE potd_votes ADD COLUMN preference INTEGER NOT NULL DEFAULT 1",
        "ALTER TABLE grounds ADD COLUMN ground_code TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE games ADD COLUMN game_code TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE users ADD COLUMN user_code TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE users ADD COLUMN profile_pic TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE ground_members ADD COLUMN max_nominations INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE games ADD COLUMN voting_token TEXT",
        "ALTER TABLE users ADD COLUMN force_password_change INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE users ADD COLUMN password_reset_token TEXT",
        "ALTER TABLE users ADD COLUMN password_reset_expires TIMESTAMP",
        "ALTER TABLE games ADD COLUMN potd_congrats_delay_minutes INTEGER NOT NULL DEFAULT 1440",
        "ALTER TABLE game_players ADD COLUMN played INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE users ADD COLUMN is_disabled INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE users ADD COLUMN disabled_reason TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE users ADD COLUMN disabled_at TIMESTAMP",
        "ALTER TABLE users ADD COLUMN disabled_by INTEGER",
        "ALTER TABLE users ADD COLUMN deleted_at TIMESTAMP",
        "ALTER TABLE users ADD COLUMN deletion_reason TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE games ADD COLUMN series_name TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE games ADD COLUMN series_day TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE grounds ADD COLUMN address TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE grounds ADD COLUMN latitude REAL",
        "ALTER TABLE grounds ADD COLUMN longitude REAL",
        "ALTER TABLE grounds ADD COLUMN maps_url TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE grounds ADD COLUMN owner_name TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE grounds ADD COLUMN owner_phone TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE grounds ADD COLUMN owner_email TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE grounds ADD COLUMN contact_public INTEGER NOT NULL DEFAULT 1",
        "ALTER TABLE grounds ADD COLUMN opening_hours TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE grounds ADD COLUMN country_code TEXT NOT NULL DEFAULT '91'",
        "ALTER TABLE grounds ADD COLUMN price_info TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE grounds ADD COLUMN description TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE grounds ADD COLUMN sports TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE grounds ADD COLUMN amenities TEXT NOT NULL DEFAULT '{}'",
        "ALTER TABLE grounds ADD COLUMN amenities_other TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE grounds ADD COLUMN rejection_reason TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE grounds ADD COLUMN sport_details TEXT NOT NULL DEFAULT '{}'",
        "ALTER TABLE grounds ADD COLUMN open_join INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE games ADD COLUMN pitch_format TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE games ADD COLUMN pitch_number INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE games ADD COLUMN allotment_id INTEGER",
        "ALTER TABLE games ADD COLUMN moderator_group_id INTEGER",
        "ALTER TABLE games ADD COLUMN payment_collection TEXT NOT NULL DEFAULT 'offline'",
        "ALTER TABLE game_players ADD COLUMN must_prepay INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE users ADD COLUMN display_name TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE users ADD COLUMN gender TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE users ADD COLUMN date_of_birth TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE users ADD COLUMN always_prepay INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE users ADD COLUMN is_guest INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE users ADD COLUMN guest_of INTEGER",
        "ALTER TABLE users ADD COLUMN max_guests INTEGER",
        "ALTER TABLE users ADD COLUMN merged_into INTEGER",
        "ALTER TABLE games ADD COLUMN hidden_from_players INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE game_players ADD COLUMN guest_label TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE users ADD COLUMN payout_upi TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE users ADD COLUMN payout_name TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE users ADD COLUMN cf_vendor_id TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE users ADD COLUMN cf_vendor_status TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE users ADD COLUMN games_filter TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE users ADD COLUMN theme_pref TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE game_players ADD COLUMN list_at TIMESTAMP",
        "ALTER TABLE game_players ADD COLUMN tentative INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE game_players ADD COLUMN tentative_reminded INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE games ADD COLUMN low_turnout_alerted INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE games ADD COLUMN potd_player_id INTEGER",
        "ALTER TABLE games ADD COLUMN tentative_alert_at TEXT",
        "ALTER TABLE games ADD COLUMN cancel_reason TEXT",
        "ALTER TABLE game_players ADD COLUMN tentative_nudged_at TEXT",
        "ALTER TABLE games ADD COLUMN confirmed_announced_at TIMESTAMP",
        "ALTER TABLE games ADD COLUMN receiver_id INTEGER",
        "ALTER TABLE games ADD COLUMN cancelled_ground_cost REAL",
        """CREATE TABLE IF NOT EXISTS payment_receivers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            nick_name TEXT NOT NULL,
            created_by INTEGER REFERENCES users(id),
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            deleted_at TIMESTAMP
        )""",
        """CREATE TABLE IF NOT EXISTS payment_receiver_methods (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            receiver_id INTEGER NOT NULL REFERENCES payment_receivers(id),
            kind TEXT NOT NULL,
            value TEXT NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0
        )""",
        """CREATE TABLE IF NOT EXISTS payment_receiver_grounds (
            receiver_id INTEGER NOT NULL REFERENCES payment_receivers(id),
            ground_id INTEGER NOT NULL REFERENCES grounds(id),
            PRIMARY KEY (receiver_id, ground_id)
        )""",
        "ALTER TABLE payment_receivers ADD COLUMN user_id INTEGER REFERENCES users(id)",
        "ALTER TABLE payments ADD COLUMN received_amount REAL NOT NULL DEFAULT 0",
        "ALTER TABLE payments ADD COLUMN received_at TIMESTAMP",
        "ALTER TABLE payments ADD COLUMN received_by INTEGER",
        "ALTER TABLE payments ADD COLUMN refund_due INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE payments ADD COLUMN proof_status TEXT NOT NULL DEFAULT ''",
        """UPDATE games SET max_players = (SELECT COUNT(*) FROM game_players gp WHERE gp.game_id = games.id AND gp.played = 1)
           WHERE status = 'completed'
             AND (SELECT COUNT(*) FROM game_players gp WHERE gp.game_id = games.id AND gp.played = 1) > max_players""",
        """CREATE TABLE IF NOT EXISTS payment_orders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            order_id TEXT NOT NULL UNIQUE,
            game_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            base_amount REAL NOT NULL,
            fee_amount REAL NOT NULL,
            order_amount REAL NOT NULL,
            vendor_id TEXT NOT NULL,
            vendor_amount REAL NOT NULL,
            commission_amount REAL NOT NULL,
            status TEXT NOT NULL DEFAULT 'created',
            cf_payment_id TEXT NOT NULL DEFAULT '',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            paid_at TIMESTAMP,
            FOREIGN KEY (game_id) REFERENCES games(id),
            FOREIGN KEY (user_id) REFERENCES users(id)
        )""",
        "CREATE INDEX IF NOT EXISTS idx_payment_orders_game_user ON payment_orders(game_id, user_id)",
        """CREATE TABLE IF NOT EXISTS moderator_groups (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ground_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            created_by INTEGER NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (ground_id) REFERENCES grounds(id),
            UNIQUE(ground_id, name)
        )""",
        """CREATE TABLE IF NOT EXISTS moderator_group_members (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            group_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            added_by INTEGER,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (group_id) REFERENCES moderator_groups(id),
            FOREIGN KEY (user_id) REFERENCES users(id),
            UNIQUE(group_id, user_id)
        )""",
        """CREATE TABLE IF NOT EXISTS ground_allotments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ground_id INTEGER NOT NULL,
            sport_type TEXT NOT NULL DEFAULT '',
            pitch_format TEXT NOT NULL DEFAULT '',
            pitch_number INTEGER NOT NULL DEFAULT 0,
            allot_date TEXT NOT NULL,
            start_time TEXT NOT NULL,
            duration_minutes INTEGER NOT NULL DEFAULT 60,
            moderator_user_id INTEGER,
            moderator_group_id INTEGER,
            rent REAL NOT NULL DEFAULT 0,
            rent_paid INTEGER NOT NULL DEFAULT 0,
            notes TEXT NOT NULL DEFAULT '',
            series_key TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'confirmed',
            created_by INTEGER NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (ground_id) REFERENCES grounds(id)
        )""",
        "CREATE INDEX IF NOT EXISTS idx_allotments_ground_date ON ground_allotments(ground_id, allot_date)",
        "CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '')",
        """CREATE TABLE IF NOT EXISTS game_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            game_id INTEGER NOT NULL,
            kind TEXT NOT NULL,
            user_id INTEGER,
            actor_id INTEGER,
            amount REAL,
            note TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
        )""",
        "CREATE INDEX IF NOT EXISTS idx_game_events_game ON game_events(game_id)",
        """CREATE TABLE IF NOT EXISTS ground_register_requests (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
            status TEXT NOT NULL DEFAULT 'pending',
            note TEXT NOT NULL DEFAULT '',
            reason TEXT NOT NULL DEFAULT '',
            decided_by INTEGER,
            decided_at TIMESTAMP,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )""",
    ]
    for migration in migrations:
        try:
            await db.execute(migration)
        except Exception:
            pass

    # v1.76: a game is announced to ground subscribers once (B1). Games already opened count as announced.
    game_cols = {r[1] for r in await (await db.execute("PRAGMA table_info(games)")).fetchall()}
    if "announced_at" not in game_cols:
        await db.execute("ALTER TABLE games ADD COLUMN announced_at TIMESTAMP")
        await db.execute("UPDATE games SET announced_at = COALESCE(created_at, CURRENT_TIMESTAMP) WHERE status != 'draft'")
    if "notify_subscribers" not in game_cols:
        await db.execute("ALTER TABLE games ADD COLUMN notify_subscribers INTEGER NOT NULL DEFAULT 1")
    pay_cols = {r[1] for r in await (await db.execute("PRAGMA table_info(payments)")).fetchall()}
    if "refund_amount" not in pay_cols:
        await db.execute("ALTER TABLE payments ADD COLUMN refund_amount REAL NOT NULL DEFAULT 0")
    gp_cols = {r[1] for r in await (await db.execute("PRAGMA table_info(game_players)")).fetchall()}
    if "late_quit_charge" not in gp_cols:
        await db.execute("ALTER TABLE game_players ADD COLUMN late_quit_charge INTEGER")

    # Migrate user_roles CHECK constraint to support new roles (existing DBs)
    try:
        await db.executescript("""
            CREATE TABLE IF NOT EXISTS user_roles_new (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                role TEXT NOT NULL CHECK(role IN ('admin', 'ground_admin', 'ground_management', 'moderator', 'payment_receiver', 'user', 'readonly')),
                FOREIGN KEY (user_id) REFERENCES users(id),
                UNIQUE(user_id, role)
            );
            INSERT OR IGNORE INTO user_roles_new (id, user_id, role)
                SELECT id, user_id, role FROM user_roles;
            DROP TABLE user_roles;
            ALTER TABLE user_roles_new RENAME TO user_roles;
        """)
    except Exception:
        pass

    # Migrate potd_votes UNIQUE constraint for ranked voting (existing DBs)
    try:
        await db.executescript("""
            CREATE TABLE IF NOT EXISTS potd_votes_new (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                game_id INTEGER NOT NULL,
                voter_id INTEGER NOT NULL,
                player_id INTEGER NOT NULL,
                preference INTEGER NOT NULL DEFAULT 1,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (game_id) REFERENCES games(id),
                FOREIGN KEY (voter_id) REFERENCES users(id),
                FOREIGN KEY (player_id) REFERENCES users(id),
                UNIQUE(game_id, voter_id, preference)
            );
            INSERT OR IGNORE INTO potd_votes_new (id, game_id, voter_id, player_id, preference, created_at)
                SELECT id, game_id, voter_id, player_id, preference, created_at FROM potd_votes;
            DROP TABLE potd_votes;
            ALTER TABLE potd_votes_new RENAME TO potd_votes;
        """)
    except Exception:
        pass

    # Seed default moderator preferences
    defaults = [
        ("soccer", 16), ("cricket", 14), ("badminton", 4),
        ("basketball", 10), ("hockey", 14),
    ]
    for sport, count in defaults:
        try:
            await db.execute(
                "INSERT OR IGNORE INTO moderator_preferences (sport_type, default_max_players) VALUES (?, ?)",
                (sport, count)
            )
        except Exception:
            pass

    # Migrate old 'name' column to first_name/last_name if needed
    try:
        cursor = await db.execute(
            "SELECT id, name FROM users WHERE (first_name = '' OR first_name IS NULL) AND name IS NOT NULL AND name != ''"
        )
        rows = await cursor.fetchall()
        for row in rows:
            parts = row["name"].split(" ", 1)
            fn = parts[0]
            ln = parts[1] if len(parts) > 1 else ""
            await db.execute("UPDATE users SET first_name = ?, last_name = ? WHERE id = ?", (fn, ln, row["id"]))
    except Exception:
        pass

    # Migrate old 'football' sport_type to 'soccer'
    try:
        await db.execute("UPDATE games SET sport_type = 'soccer' WHERE sport_type = 'football'")
    except Exception:
        pass

    # Fix sample user names: replace role-based last names with proper surnames
    role_name_fixes = {
        "Admin": "Joseph",
        "Goalie": "Ferguson",
        "Midfielder": "Beckham",
        "Striker": "Ronaldo",
        "Keeper": "Schmeichel",
        "Forward": "Henry",
    }
    try:
        cursor = await db.execute("SELECT id, first_name, last_name, name FROM users")
        rows = await cursor.fetchall()
        for row in rows:
            ln = row["last_name"] or ""
            if ln in role_name_fixes:
                new_ln = role_name_fixes[ln]
                new_name = f"{row['first_name']} {new_ln}".strip()
                await db.execute(
                    "UPDATE users SET last_name = ?, name = ? WHERE id = ?",
                    (new_ln, new_name, row["id"])
                )
    except Exception:
        pass

    # Seed default role theme colors
    default_themes = [
        ("admin", "#7f1d1d", "#7f1d1d", "#7f1d1d", "#991b1b", "#7f1d1d"),       # Maroon
        ("moderator", "#1d4ed8", "#1d4ed8", "#1d4ed8", "#1e40af", "#1d4ed8"),    # Blue
        ("ground_management", "#6b7280", "#6b7280", "#6b7280", "#4b5563", "#6b7280"),  # Light Grey
        ("user", "#16a34a", "#16a34a", "#16a34a", "#15803d", "#16a34a"),          # Green
        ("readonly", "#16a34a", "#16a34a", "#16a34a", "#15803d", "#16a34a"),      # Green (same as user)
    ]
    for role, primary, header, btn, btn_hover, accent in default_themes:
        try:
            await db.execute(
                """INSERT OR IGNORE INTO role_theme_settings
                   (role, primary_color, header_bg, button_bg, button_hover, accent_color)
                   VALUES (?, ?, ?, ?, ?, ?)""",
                (role, primary, header, btn, btn_hover, accent)
            )
        except Exception:
            pass

    await _migrate_user_country_codes(db)
    await db.commit()
    await _migrate_group_chat(db)

    # Migrations for existing databases
    try:
        await db.execute("ALTER TABLE moderator_groups ADD COLUMN parent_id INTEGER REFERENCES moderator_groups(id)")
    except Exception:
        pass
    try:
        await db.execute("ALTER TABLE games ADD COLUMN ground_cost REAL NOT NULL DEFAULT 0")
    except Exception:
        pass
    try:
        await db.execute("ALTER TABLE payments ADD COLUMN paid_amount REAL NOT NULL DEFAULT 0")
    except Exception:
        pass
    for col in ("paid_by INTEGER", "paid_via TEXT NOT NULL DEFAULT ''", "proof_file TEXT NOT NULL DEFAULT ''", "proof_note TEXT NOT NULL DEFAULT ''"):
        try:
            await db.execute(f"ALTER TABLE payments ADD COLUMN {col}")
        except Exception:
            pass
    try:
        # Backfill ground_cost for existing games where it is 0
        cursor = await db.execute("SELECT id, cost_per_person, max_players FROM games WHERE ground_cost = 0 OR ground_cost IS NULL")
        rows = await cursor.fetchall()
        for row in rows:
            await db.execute(
                "UPDATE games SET ground_cost = ? WHERE id = ?",
                (row["cost_per_person"] * row["max_players"], row["id"])
            )
        await db.commit()
    except Exception:
        pass
    try:
        # Backfill paid_amount for existing paid payments
        await db.execute("UPDATE payments SET paid_amount = amount WHERE status = 'paid' AND paid_amount = 0")
        await db.commit()
    except Exception:
        pass
    try:
        await db.execute("ALTER TABLE games ADD COLUMN note_before_players TEXT")
    except Exception:
        pass
    try:
        await db.execute("ALTER TABLE games ADD COLUMN note_after_players TEXT")
    except Exception:
        pass
    try:
        await db.execute("ALTER TABLE goal_scorers ADD COLUMN own_goals INTEGER NOT NULL DEFAULT 0")
    except Exception:
        pass

    # Seed data based on SEED_MODE
    if SEED_MODE == "production":
        await _seed_production_data(db)

    await db.close()


async def _seed_production_data(db: aiosqlite.Connection):
    """Seed the production instance with 2 admin users + 20 test users.
    Only runs once (skips if users already exist).
    """
    from .auth import hash_password

    cursor = await db.execute("SELECT COUNT(*) as cnt FROM users")
    count = (await cursor.fetchone())["cnt"]
    if count > 0:
        return  # Already seeded

    password_hash = hash_password("password123")

    # --- 2 Admin users ---
    admin_users = [
        {
            "first_name": "Tittle", "last_name": "Joseph",
            "phone": "9900000001", "email": "tittlejoseph@gmail.com",
            "sports": "soccer,cricket", "locations": "Bangalore",
            "sport_positions": _json.dumps({"soccer": ["Midfielder"], "cricket": ["Batsman"]}),
        },
        {
            "first_name": "Elite", "last_name": "Dev",
            "phone": "9900000002", "email": "elitedevlit@gmail.com",
            "sports": "soccer,cricket,badminton", "locations": "Bangalore",
            "sport_positions": _json.dumps({"soccer": ["Striker"], "cricket": ["Bowler"], "badminton": ["Singles"]}),
        },
    ]

    for admin in admin_users:
        full_name = f"{admin['first_name']} {admin['last_name']}"
        cursor = await db.execute(
            """INSERT INTO users (first_name, last_name, name, phone, email, password_hash,
               notification_preference, sports, locations, sport_positions, force_password_change)
               VALUES (?, ?, ?, ?, ?, ?, 'whatsapp', ?, ?, ?, 0)""",
            (admin["first_name"], admin["last_name"], full_name,
             admin["phone"], admin["email"], password_hash,
             admin["sports"], admin["locations"], admin["sport_positions"])
        )
        uid = cursor.lastrowid
        await db.execute("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'admin')", (uid,))
        await db.execute("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'ground_management')", (uid,))
        await db.execute("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'moderator')", (uid,))
        await db.execute("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'user')", (uid,))

    # --- 20 Test users ---
    test_users = [
        {"first_name": "Rahul",    "last_name": "Sharma",    "sports": "soccer,cricket"},
        {"first_name": "Priya",    "last_name": "Patel",     "sports": "badminton,cricket"},
        {"first_name": "Amit",     "last_name": "Kumar",     "sports": "soccer"},
        {"first_name": "Neha",     "last_name": "Singh",     "sports": "soccer,basketball"},
        {"first_name": "Vikram",   "last_name": "Reddy",     "sports": "cricket"},
        {"first_name": "Ananya",   "last_name": "Gupta",     "sports": "badminton"},
        {"first_name": "Rohan",    "last_name": "Verma",     "sports": "soccer,hockey"},
        {"first_name": "Sneha",    "last_name": "Iyer",      "sports": "cricket,badminton"},
        {"first_name": "Arjun",    "last_name": "Nair",      "sports": "soccer"},
        {"first_name": "Kavita",   "last_name": "Menon",     "sports": "basketball"},
        {"first_name": "Suresh",   "last_name": "Pillai",    "sports": "soccer,cricket"},
        {"first_name": "Divya",    "last_name": "Rao",       "sports": "badminton,hockey"},
        {"first_name": "Manish",   "last_name": "Joshi",     "sports": "soccer"},
        {"first_name": "Pooja",    "last_name": "Desai",     "sports": "cricket"},
        {"first_name": "Rajesh",   "last_name": "Kulkarni",  "sports": "soccer,basketball"},
        {"first_name": "Meera",    "last_name": "Chatterjee","sports": "badminton"},
        {"first_name": "Sanjay",   "last_name": "Mishra",    "sports": "hockey,soccer"},
        {"first_name": "Lakshmi",  "last_name": "Venkat",    "sports": "cricket,soccer"},
        {"first_name": "Karthik",  "last_name": "Bhat",      "sports": "soccer"},
        {"first_name": "Ritu",     "last_name": "Agarwal",   "sports": "badminton,basketball"},
    ]

    for i, user in enumerate(test_users, start=1):
        phone = f"990000010{i}" if i < 10 else f"99000001{i}"
        full_name = f"{user['first_name']} {user['last_name']}"
        cursor = await db.execute(
            """INSERT INTO users (first_name, last_name, name, phone, email, password_hash,
               notification_preference, sports, locations, sport_positions, force_password_change)
               VALUES (?, ?, ?, ?, ?, ?, 'whatsapp', ?, 'Bangalore', '', 1)""",
            (user["first_name"], user["last_name"], full_name,
             phone, f"{user['first_name'].lower()}.{user['last_name'].lower()}@test.com",
             password_hash, user["sports"])
        )
        uid = cursor.lastrowid
        await db.execute("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'user')", (uid,))

    # Create default location and ground for Bangalore
    await db.execute(
        "INSERT OR IGNORE INTO locations (name, created_by) VALUES ('Bangalore', 1)"
    )
    await db.execute(
        "INSERT OR IGNORE INTO grounds (name, location, created_by, ground_code) VALUES ('Whitefield United', 'Bangalore', 1, 'G001')"
    )

    await db.commit()
