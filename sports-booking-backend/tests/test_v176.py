"""v1.76 (WhatsApp-flow report): authorization for every payment and chat endpoint by role, plus late quit,
fee change after payment, hidden-game access, one-time announcement and ISO times.

Run: cd sports-booking-backend && poetry run python -m unittest tests.test_v176 -v
"""
import os
import sqlite3
import tempfile
import unittest
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

_tmp = tempfile.mkdtemp()
os.environ.setdefault("DATABASE_PATH", os.path.join(_tmp, "v176.db"))
os.environ.setdefault("UPLOAD_DIR", os.path.join(_tmp, "uploads"))
for k in ("RESEND_API_KEY", "SENDGRID_API_KEY", "SMTP_HOST", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN",
          "TWILIO_VERIFY_SERVICE_SID", "SEED_MODE"):
    os.environ.pop(k, None)

from fastapi.testclient import TestClient  # noqa: E402

from app.auth import create_access_token  # noqa: E402
from app.main import app  # noqa: E402

ROLES = ("admin", "moderator", "receiver", "player", "waitlisted", "nonmember")
IST = ZoneInfo("Asia/Kolkata")


def _db():
    db = sqlite3.connect(os.environ["DATABASE_PATH"])
    db.row_factory = sqlite3.Row
    return db


class V176(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ctx = TestClient(app)
        cls.client = cls.ctx.__enter__()
        db = _db()
        cls.ids = {}
        for i, name in enumerate(ROLES + ("other_mod", "player2", "wait2")):
            cur = db.execute("INSERT INTO users (first_name, name, phone, email) VALUES (?, ?, ?, ?)",
                             (name, f"{name.title()} Test", f"99{i:08d}", f"{name}@v176.test"))
            cls.ids[name] = cur.lastrowid
        role_map = {"admin": ["admin", "user"], "moderator": ["moderator", "user"], "other_mod": ["moderator", "user"],
                    "receiver": ["payment_receiver", "user"]}
        for name, uid in cls.ids.items():
            for r in role_map.get(name, ["user"]):
                db.execute("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, ?)", (uid, r))
        cls.ground_id = db.execute("INSERT INTO grounds (name, location) VALUES ('V176 Turf', 'Testpur')").lastrowid
        cls.group_id = db.execute("INSERT INTO moderator_groups (ground_id, name, created_by) VALUES (?, 'V176 mods', ?)",
                                  (cls.ground_id, cls.ids["admin"])).lastrowid
        db.execute("INSERT INTO moderator_group_members (group_id, user_id) VALUES (?, ?)", (cls.group_id, cls.ids["moderator"]))
        cls.receiver_id = db.execute("INSERT INTO payment_receivers (nick_name, created_by, user_id) VALUES ('Turf Wallet', ?, ?)",
                                     (cls.ids["admin"], cls.ids["receiver"])).lastrowid
        db.execute("INSERT INTO payment_receiver_methods (receiver_id, kind, value) VALUES (?, 'upi', 'turfwallet@upi')",
                   (cls.receiver_id,))
        db.execute("INSERT INTO payment_receiver_grounds (receiver_id, ground_id) VALUES (?, ?)", (cls.receiver_id, cls.ground_id))
        db.commit()
        db.close()
        cls.game_id = cls._make_game(days=3)

    @classmethod
    def tearDownClass(cls):
        cls.ctx.__exit__(None, None, None)

    @classmethod
    def _make_game(cls, days=3, hours=0, status="voting_open", players=("player",), waiting=("waitlisted",),
                   timing="after", fee=1600.0, max_players=16, hidden=0):
        start = datetime.now(IST) + timedelta(days=days, hours=hours)
        db = _db()
        gid = db.execute(
            """INSERT INTO games (title, sport_type, ground_name, game_date, game_time, max_players, cost_per_person,
                                  ground_cost, payment_timing, status, created_by, moderator_group_id, receiver_id,
                                  duration_minutes, hidden_from_players, payee_user_id)
               VALUES (?, 'soccer', 'Testpur - V176 Turf', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 90, ?, ?)""",
            (f"V176 {days}d{hours}h", start.strftime("%Y-%m-%d"), start.strftime("%H:%M"), max_players,
             fee / max_players, fee, timing, status, cls.ids["moderator"], cls.group_id, cls.receiver_id, hidden,
             cls.ids["admin"])).lastrowid
        for name in players:
            db.execute("INSERT INTO game_players (game_id, user_id, status) VALUES (?, ?, 'selected')", (gid, cls.ids[name]))
            db.execute("INSERT INTO payments (game_id, user_id, amount) VALUES (?, ?, ?)", (gid, cls.ids[name], fee / max_players))
        for name in waiting:
            db.execute("INSERT INTO game_players (game_id, user_id, status) VALUES (?, ?, 'waiting')", (gid, cls.ids[name]))
        db.commit()
        db.close()
        return gid

    def h(self, name, role=None):
        hdr = {"Authorization": f"Bearer {create_access_token(self.ids[name])}"}
        if role:
            hdr["X-Active-Role"] = role
        return hdr

    def room(self, game_id=None):
        db = _db()
        g = db.execute("SELECT strftime('%w', game_date) || '|' || substr(game_time, 1, 5) || '|' || duration_minutes AS s "
                       "FROM games WHERE id = ?", (game_id or self.game_id,)).fetchone()
        db.close()
        return g["s"]

    def expect(self, allowed, call, ok_codes=(200,)):
        for name in ROLES:
            with self.subTest(role=name):
                code = call(name).status_code
                if name in allowed:
                    self.assertIn(code, ok_codes, f"{name} should be allowed, got {code}")
                else:
                    self.assertEqual(code, 403, f"{name} should get 403, got {code}")

    # ---------- B24 + payment endpoints ----------
    def _pending_proof(self):
        db = _db()
        db.execute("UPDATE payments SET proof_status = 'pending' WHERE game_id = ? AND user_id = ?",
                   (self.game_id, self.ids["player"]))
        db.commit()
        db.close()

    def test_b24_reject_proof_only_admin_moderator_receiver(self):
        p = self.ids["player"]

        def call(name):
            self._pending_proof()
            return self.client.post(f"/api/payments/proof/{self.game_id}/{p}/reject", headers=self.h(name))
        self.expect({"admin", "moderator", "receiver"}, call)
        self._pending_proof()
        self.assertEqual(self.client.post(f"/api/payments/proof/{self.game_id}/{p}/reject",
                                          headers=self.h("other_mod")).status_code, 403)
        self.assertEqual(self.client.post(f"/api/payments/proof/999999/{p}/reject", headers=self.h("player")).status_code, 403)

    def test_view_proof(self):
        p = self.ids["player"]
        self.expect({"admin", "moderator", "receiver", "player"},
                    lambda n: self.client.get(f"/api/payments/proof/{self.game_id}/{p}", headers=self.h(n)), ok_codes=(200, 404))

    def test_mark_paid_with_comment(self):
        gid = self._make_game(days=4, players=("player2",), waiting=())
        p = self.ids["player2"]

        def call(name):
            db = _db()
            db.execute("UPDATE payments SET paid_amount = 0, status = 'pending' WHERE game_id = ? AND user_id = ?", (gid, p))
            db.commit()
            db.close()
            return self.client.post("/api/payments/mark-paid-with-comment", headers=self.h(name),
                                    json={"game_id": gid, "user_id": p, "comment": "cash"})
        self.expect({"admin", "moderator", "receiver"}, call)
        db = _db()
        told = {r["user_id"] for r in db.execute(
            "SELECT user_id FROM notifications WHERE game_id = ? AND type = 'settlement_update'", (gid,))}
        db.close()
        self.assertNotIn(self.ids["other_mod"], told, "B19: moderators outside the game aren't told")

    def test_history_settle_remind(self):
        p = self.ids["player"]
        self.expect({"admin", "moderator", "receiver", "player"},
                    lambda n: self.client.get(f"/api/payments/history/{p}", headers=self.h(n)))
        self.expect({"admin", "moderator", "receiver"},
                    lambda n: self.client.post(f"/api/payments/history/{p}/remind", headers=self.h(n),
                                               json={"game_id": self.game_id, "comment": ""}), ok_codes=(200, 400))
        def settle(n):
            db = _db()
            db.execute("UPDATE payments SET paid_amount = 0, status = 'pending' WHERE game_id = ? AND user_id = ?",
                       (self.game_id, p))
            db.commit()
            db.close()
            return self.client.post(f"/api/payments/history/{p}/settle", headers=self.h(n),
                                    json={"game_id": self.game_id, "comment": ""})
        self.expect({"admin", "moderator", "receiver"}, settle)
        self.assertEqual(self.client.post(f"/api/payments/history/{p}/settle", headers=self.h("admin"),
                                          json={"game_id": 999999, "comment": ""}).status_code, 403)
        db = _db()
        db.execute("UPDATE payments SET paid_amount = 0, status = 'pending' WHERE game_id = ? AND user_id = ?", (self.game_id, p))
        db.commit()
        db.close()

    def test_summary_and_settlements(self):
        for path in ("/api/payments/summary", "/api/payments/settlements"):
            self.expect({"admin", "moderator"}, lambda n: self.client.get(path, headers=self.h(n)))

    def test_self_payment_endpoints_only_touch_own_row(self):
        for name in ROLES:
            with self.subTest(role=name):
                res = self.client.post("/api/payments/pay", headers=self.h(name), json={"game_id": self.game_id})
                if name == "player":
                    self.assertIn(res.status_code, (200, 400))
                else:
                    self.assertEqual(res.status_code, 404, "no payment row for people not confirmed")
                mine = self.client.get("/api/payments/my", headers=self.h(name)).json()
                self.assertTrue(all(m["game_id"] != self.game_id or name == "player" for m in mine))

    def test_receiver_confirm_received(self):
        p = self.ids["player"]
        self.expect({"admin", "receiver"},
                    lambda n: self.client.post(f"/api/receivers/games/{self.game_id}/players/{p}/received",
                                               headers=self.h(n), json={"received": True}), ok_codes=(200, 400))

    def test_game_payment_actions(self):
        p = self.ids["player"]
        gid = self.game_id
        self.expect({"admin", "moderator"}, lambda n: self.client.post(
            f"/api/games/{gid}/settle-excess", headers=self.h(n), json={"user_id": p}), ok_codes=(400,))
        self.expect({"admin", "moderator"}, lambda n: self.client.post(
            f"/api/games/{gid}/remind-unpaid", headers=self.h(n)), ok_codes=(200, 400))

    # ---------- B28/B29 chat ----------
    def test_b28_chat_read_and_post_by_role(self):
        slot = self.room()
        members = {"admin", "moderator", "player", "waitlisted"}
        self.expect(members, lambda n: self.client.get(
            "/api/discussions/messages", params={"ground_id": self.ground_id, "slot": slot}, headers=self.h(n)))
        self.expect(members, lambda n: self.client.get(
            "/api/discussions/messages", params={"game_id": self.game_id}, headers=self.h(n)))
        self.expect(members, lambda n: self.client.post(
            "/api/discussions/messages", headers=self.h(n),
            json={"message": f"hi from {n}", "ground_id": self.ground_id, "slot": slot}))
        self.expect(members, lambda n: self.client.post(
            "/api/discussions/messages", headers=self.h(n), json={"message": "game hi", "game_id": self.game_id}))
        self.expect(members, lambda n: self.client.get(
            f"/api/discussions/groups/{self.ground_id}/members", params={"slot": slot}, headers=self.h(n)))
        self.expect(members, lambda n: self.client.get(
            "/api/discussions/media", params={"game_id": self.game_id}, headers=self.h(n)))
        self.expect(members, lambda n: self.client.post(
            "/api/discussions/messages/with-media", headers=self.h(n),
            data={"message": "pic", "ground_id": str(self.ground_id), "slot": slot},
            files={"file": ("a.png", b"\x89PNG\r\n", "image/png")}))

    def test_b28_unscoped_list_only_my_groups(self):
        slot = self.room()
        self.client.post("/api/discussions/messages", headers=self.h("player"),
                         json={"message": "secret group talk", "ground_id": self.ground_id, "slot": slot})
        for name in ("nonmember", "receiver"):
            msgs = self.client.get("/api/discussions/messages", headers=self.h(name)).json()
            self.assertFalse([m for m in msgs if m["message"] == "secret group talk"], name)
        msgs = self.client.get("/api/discussions/messages", headers=self.h("player")).json()
        self.assertTrue([m for m in msgs if m["message"] == "secret group talk"])

    def test_b29_post_without_room_is_422(self):
        for body in ({"message": "x"}, {"message": "x", "ground_id": self.ground_id},
                     {"message": "x", "ground_id": self.ground_id, "slot": "9|99:99|1"},
                     {"message": "x", "game_id": 999999}):
            with self.subTest(body=body):
                self.assertEqual(self.client.post("/api/discussions/messages", headers=self.h("admin"), json=body).status_code, 422)
        res = self.client.post("/api/discussions/messages/with-media", headers=self.h("admin"),
                               data={"message": "x"}, files={"file": ("a.png", b"\x89PNG\r\n", "image/png")})
        self.assertEqual(res.status_code, 422)

    def test_reactions_and_comments_need_membership(self):
        slot = self.room()
        res = self.client.post("/api/discussions/messages/with-media", headers=self.h("player"),
                               data={"message": "pic", "ground_id": str(self.ground_id), "slot": slot},
                               files={"file": ("b.png", b"\x89PNG\r\n", "image/png")}).json()
        media_id, msg_id = res["media"]["id"], res["id"]
        members = {"admin", "moderator", "player", "waitlisted"}
        self.expect(members, lambda n: self.client.post("/api/discussions/reactions", headers=self.h(n),
                                                        json={"target_type": "message", "target_id": msg_id, "emoji": "+1"}))
        self.expect(members, lambda n: self.client.get(f"/api/discussions/media/{media_id}/comments", headers=self.h(n)))
        self.expect(members, lambda n: self.client.post(f"/api/discussions/media/{media_id}/comments", headers=self.h(n),
                                                        json={"comment": "nice"}))

    # ---------- B8 ----------
    def test_b8_times_are_iso_with_zone(self):
        slot = self.room()
        self.client.post("/api/discussions/messages", headers=self.h("player"),
                         json={"message": "time check", "ground_id": self.ground_id, "slot": slot})
        msgs = self.client.get("/api/discussions/messages", params={"ground_id": self.ground_id, "slot": slot},
                               headers=self.h("player")).json()
        self.assertTrue(msgs and all(m["created_at"].endswith("Z") and "T" in m["created_at"] for m in msgs))
        game = self.client.get(f"/api/games/{self.game_id}", headers=self.h("moderator")).json()
        self.assertTrue(game["created_at"].endswith("Z"))

    # ---------- B2/B3 late quit ----------
    def test_late_self_quit_with_waiting_list_is_free(self):
        gid = self._make_game(days=0, hours=1, players=("player",), waiting=("waitlisted",))
        check = self.client.get(f"/api/games/{gid}/quit-penalty-check", headers=self.h("player")).json()
        self.assertEqual(check["action"], "remove")
        res = self.client.delete(f"/api/games/{gid}/vote", headers=self.h("player"))
        self.assertEqual(res.status_code, 200, res.text)
        self.assertFalse(res.json()["must_pay"])

    def test_late_self_quit_without_waiting_list_is_blocked_and_check_says_so(self):
        gid = self._make_game(days=0, hours=1, players=("player",), waiting=())
        check = self.client.get(f"/api/games/{gid}/quit-penalty-check", headers=self.h("player")).json()
        self.assertEqual(check["action"], "blocked")
        self.assertFalse(check["allowed"])
        res = self.client.delete(f"/api/games/{gid}/vote", headers=self.h("player"))
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.json()["detail"], check["reason"])

    def test_late_moderator_removal_charge_or_waive(self):
        for charge in (True, False):
            with self.subTest(charge=charge):
                gid = self._make_game(days=0, hours=1, players=("player",), waiting=())
                p = self.ids["player"]
                check = self.client.get(f"/api/games/{gid}/quit-penalty-check", params={"player_id": p},
                                        headers=self.h("moderator")).json()
                self.assertEqual(check["action"], "choose")
                self.assertEqual(self.client.delete(f"/api/games/{gid}/players/{p}", headers=self.h("moderator")).status_code, 409)
                res = self.client.delete(f"/api/games/{gid}/players/{p}", params={"charge": str(charge).lower()},
                                         headers=self.h("moderator"))
                self.assertEqual(res.status_code, 200, res.text)
                self.assertEqual(res.json()["must_pay"], charge)
                db = _db()
                pay = db.execute("SELECT 1 FROM payments WHERE game_id = ? AND user_id = ?", (gid, p)).fetchone()
                db.close()
                self.assertEqual(pay is not None, charge)

    def test_quit_penalty_window_check_matches_action(self):
        gid = self._make_game(days=0, hours=5, players=("player",), waiting=())
        db = _db()
        db.execute("UPDATE games SET quit_penalty_hours = 6 WHERE id = ?", (gid,))
        db.commit()
        db.close()
        check = self.client.get(f"/api/games/{gid}/quit-penalty-check", headers=self.h("player")).json()
        self.assertEqual(check["action"], "remove_and_pay")
        res = self.client.delete(f"/api/games/{gid}/vote", headers=self.h("player")).json()
        self.assertEqual(res["must_pay"], check["must_pay"])

    # ---------- B5 / B26 / B31 ----------
    def test_fee_change_after_payment_sets_refund_due(self):
        gid = self._make_game(days=5, players=("player",), waiting=(), fee=1600.0, max_players=4)
        p = self.ids["player"]
        db = _db()
        db.execute("UPDATE payments SET paid_amount = 400, status = 'paid' WHERE game_id = ? AND user_id = ?", (gid, p))
        db.commit()
        db.close()
        res = self.client.put(f"/api/games/{gid}", headers=self.h("moderator"), json={"ground_cost": 1200})
        self.assertEqual(res.status_code, 200, res.text)
        db = _db()
        pay = db.execute("SELECT amount, refund_due, refund_amount FROM payments WHERE game_id = ? AND user_id = ?", (gid, p)).fetchone()
        notes = [r["message"] for r in db.execute("SELECT message FROM notifications WHERE game_id = ? AND user_id = ?", (gid, p))]
        db.close()
        self.assertEqual(pay["amount"], 300)
        self.assertEqual(pay["refund_due"], 1)
        self.assertEqual(pay["refund_amount"], 100)
        self.assertTrue(any("You paid ₹400; ₹100 will be returned" in n for n in notes), notes)
        self.assertTrue(any("Your share is now ₹300" in n for n in notes), notes)
        mine = [m for m in self.client.get("/api/payments/my", headers=self.h("player")).json() if m["game_id"] == gid]
        self.assertTrue(mine[0]["refund_due"])
        self.assertEqual(mine[0]["refund_amount"], 100)
        self.client.post(f"/api/games/{gid}/settle-excess", headers=self.h("moderator"), json={"user_id": p})
        db = _db()
        self.assertEqual(db.execute("SELECT refund_due FROM payments WHERE game_id = ? AND user_id = ?", (gid, p)).fetchone()[0], 0)
        db.close()

    # ---------- B7 ----------
    def test_hidden_game_open_to_listed_players_and_moderators(self):
        gid = self._make_game(days=6, players=("player",), waiting=("waitlisted",), hidden=1)
        for name, role in (("player", "user"), ("waitlisted", "user"), ("moderator", "user"), ("moderator", None),
                           ("admin", None)):
            with self.subTest(name=name, role=role):
                self.assertEqual(self.client.get(f"/api/games/{gid}", headers=self.h(name, role)).status_code, 200)
        self.assertEqual(self.client.get(f"/api/games/{gid}", headers=self.h("nonmember", "user")).status_code, 404)
        listed = [g["id"] for g in self.client.get("/api/games", headers=self.h("nonmember", "user")).json()]
        self.assertNotIn(gid, listed)

    # ---------- B1 ----------
    def test_b1_announce_once_and_toggle(self):
        gid = self._make_game(days=7, status="draft", players=(), waiting=())
        db = _db()
        db.execute("INSERT OR IGNORE INTO ground_members (ground_id, user_id) VALUES (?, ?)", (self.ground_id, self.ids["nonmember"]))
        db.commit()
        db.close()

        def count(g):
            db = _db()
            n = db.execute("SELECT COUNT(*) FROM notifications WHERE game_id = ? AND type = 'voting_opened'", (g,)).fetchone()[0]
            db.close()
            return n
        self.assertEqual(self.client.post(f"/api/games/{gid}/open-voting", headers=self.h("moderator")).status_code, 200)
        first = count(gid)
        self.assertGreater(first, 0)
        self.client.post(f"/api/games/{gid}/visibility", headers=self.h("moderator"), json={"hidden": True})
        self.client.post(f"/api/games/{gid}/visibility", headers=self.h("moderator"), json={"hidden": False})
        self.assertEqual(count(gid), first, "unhiding an announced game must not announce again")

        quiet = self._make_game(days=8, status="draft", players=(), waiting=())
        self.client.post(f"/api/games/{quiet}/open-voting", headers=self.h("moderator"), json={"notify_subscribers": False})
        self.assertEqual(count(quiet), 0)

    # ---------- B4 ----------
    def test_b4_pitch_range(self):
        from app.routers.games_router import side_range
        self.assertEqual(side_range("9-a-side"), (15, 24))
        self.assertEqual(side_range("5-a-side"), (8, 16))
        self.assertIsNone(side_range(""))

    # ---------- B25 ----------
    def test_b25_reminder_uses_game_receiver(self):
        gid = self._make_game(days=0, hours=-3, status="completed", players=("player",), waiting=())
        res = self.client.post(f"/api/games/{gid}/remind-unpaid", headers=self.h("moderator"))
        self.assertEqual(res.status_code, 200, res.text)
        self.assertIn("Pay to: Turf Wallet (turfwallet@upi)", res.json()["whatsapp_message"])
        db = _db()
        msg = db.execute("SELECT message FROM notifications WHERE game_id = ? AND type = 'payment_reminder'", (gid,)).fetchone()[0]
        db.close()
        self.assertIn("Turf Wallet (turfwallet@upi)", msg)
        self.assertNotIn("Admin Test", msg)

    # ---------- B10 ----------
    def test_b10_promoted_player_goes_to_end(self):
        gid = self._make_game(days=9, players=("player", "player2"), waiting=("waitlisted",), max_players=2)
        self.client.delete(f"/api/games/{gid}/vote", headers=self.h("player"))
        g = self.client.get(f"/api/games/{gid}", headers=self.h("moderator")).json()
        self.assertEqual([p["user_id"] for p in g["selected_players"]], [self.ids["player2"], self.ids["waitlisted"]])

    # ---------- B14 ----------
    def test_b14_nudge_throttled(self):
        gid = self._make_game(days=9, players=("player",), waiting=())
        db = _db()
        db.execute("UPDATE game_players SET tentative = 1 WHERE game_id = ?", (gid,))
        db.commit()
        db.close()
        p = self.ids["player"]
        self.assertEqual(self.client.post(f"/api/games/{gid}/players/{p}/nudge", headers=self.h("moderator")).status_code, 200)
        res = self.client.post(f"/api/games/{gid}/players/{p}/nudge", headers=self.h("moderator"))
        self.assertEqual(res.status_code, 400)
        self.assertIn("Already nudged", res.json()["detail"])

    # ---------- B15 / B27 ----------
    def test_b15_guest_names_unique_and_labelled(self):
        gid = self._make_game(days=9, players=("player",), waiting=())
        res = self.client.post(f"/api/games/{gid}/guests", headers=self.h("player"), json={"name": "Nitin"})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["name"], "Nitin (guest of Player Test)")
        dup = self.client.post(f"/api/games/{gid}/guests", headers=self.h("player"), json={"name": " nitin "})
        self.assertEqual(dup.status_code, 400)
        anon = self.client.post(f"/api/games/{gid}/guests", headers=self.h("player"), json={"name": ""}).json()
        self.assertTrue(anon["name"].startswith("Guest ") and anon["name"].endswith("(guest of Player Test)"))

    def test_b27_no_guests_after_start(self):
        gid = self._make_game(days=0, hours=-0.5, status="in_progress", players=("player",), waiting=())
        res = self.client.post(f"/api/games/{gid}/guests", headers=self.h("player"), json={"name": "Late"})
        self.assertEqual(res.status_code, 400)
        self.assertIn("started", res.json()["detail"])

    # ---------- B30 ----------
    def test_b30_delete_cancelled_game(self):
        gid = self._make_game(days=9, status="cancelled", players=("player",), waiting=())
        db = _db()
        db.execute("INSERT INTO payment_settlements (game_id, user_id, moderator_id, comment, action_date) VALUES (?, ?, ?, 'x', '2026-12-20')",
                   (gid, self.ids["player"], self.ids["moderator"]))
        db.execute("UPDATE payments SET paid_amount = 100 WHERE game_id = ?", (gid,))
        db.commit()
        db.close()
        res = self.client.delete(f"/api/games/{gid}", headers=self.h("admin"))
        self.assertEqual(res.status_code, 409)
        self.assertIn("refunded", res.json()["detail"])
        db = _db()
        db.execute("UPDATE payments SET paid_amount = 0 WHERE game_id = ?", (gid,))
        db.commit()
        db.close()
        res = self.client.delete(f"/api/games/{gid}", headers=self.h("admin"))
        self.assertEqual(res.status_code, 200, res.text)

    def test_b30_delete_started_game_with_payment_history(self):
        gid = self._make_game(days=0, hours=-0.5, status="in_progress", players=("player",), waiting=())
        db = _db()
        db.execute("INSERT INTO payment_settlements (game_id, user_id, moderator_id, comment, action_date) VALUES (?, ?, ?, 'x', '2026-12-20')",
                   (gid, self.ids["player"], self.ids["moderator"]))
        db.execute("UPDATE payments SET paid_amount = 50 WHERE game_id = ?", (gid,))
        db.commit()
        db.close()
        res = self.client.delete(f"/api/games/{gid}", headers=self.h("admin"))
        self.assertEqual(res.status_code, 409)
        self.assertIn("Cancel it", res.json()["detail"])
        db = _db()
        db.execute("UPDATE payments SET paid_amount = 0 WHERE game_id = ?", (gid,))
        db.commit()
        db.close()
        self.assertEqual(self.client.delete(f"/api/games/{gid}", headers=self.h("admin")).status_code, 200)

    # ---------- B11 / G7 ----------
    def test_g7_keyword_search(self):
        gid = self._make_game(days=10, players=(), waiting=())
        db = _db()
        db.execute("UPDATE games SET title = 'Sunday Smashers' WHERE id = ?", (gid,))
        db.commit()
        db.close()
        ids = [g["id"] for g in self.client.get("/api/games/search/games", params={"q": "smash"}, headers=self.h("player")).json()]
        self.assertIn(gid, ids)
        ids = [g["id"] for g in self.client.get("/api/games/search/games", params={"q": "zzz-nothing"}, headers=self.h("player")).json()]
        self.assertNotIn(gid, ids)

    # ---------- B20 ----------
    def test_b20_no_guests_in_impersonation_search(self):
        gid = self._make_game(days=9, players=("player",), waiting=())
        self.client.post(f"/api/games/{gid}/guests", headers=self.h("player"), json={"name": "Shadow"})
        res = self.client.get("/api/impersonation/targets", params={"search": "Shadow"}, headers=self.h("admin"))
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json(), [])

    # ---------- B22 ----------
    def test_b22_team_names(self):
        gid = self._make_game(days=9, players=("player",), waiting=())
        db = _db()
        tid = db.execute("INSERT INTO game_teams (game_id, team_name, team_order) VALUES (?, 'Red', 1)", (gid,)).lastrowid
        db.execute("UPDATE game_players SET team_id = ? WHERE game_id = ?", (tid, gid))
        db.commit()
        db.close()
        g = self.client.get(f"/api/games/{gid}", headers=self.h("player")).json()
        self.assertEqual(g["selected_players"][0]["team_name"], "Red")

    # ---------- B4 validation ----------
    def test_b4_out_of_range_is_an_error(self):
        import asyncio
        import aiosqlite
        from fastapi import HTTPException
        from app.routers.games_router import _validate_game_fields

        async def check(n):
            async with aiosqlite.connect(os.environ["DATABASE_PATH"]) as db:
                db.row_factory = aiosqlite.Row
                await _validate_game_fields(db, sport="soccer", ground_name="", max_players=n, ground_cost=0, duration=90,
                                            date="", time="", check_sport=False, check_ground=False, check_date=False,
                                            pitch_format="9-a-side")
        asyncio.run(check(24))
        with self.assertRaises(HTTPException) as e:
            asyncio.run(check(25))
        self.assertIn("between 15 and 24", e.exception.detail)


if __name__ == "__main__":
    unittest.main()
