"""Checks for the Dec 2026 test-feedback fixes (F2 send errors, F3 resend, F4 impersonation exit).

Run: cd sports-booking-backend && poetry run python -m unittest tests.test_report_fixes -v
"""
import os
import tempfile
import unittest
from unittest import mock

_tmp = tempfile.mkdtemp()
os.environ["DATABASE_PATH"] = os.path.join(_tmp, "test.db")
for k in ("RESEND_API_KEY", "SENDGRID_API_KEY", "SMTP_HOST", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_VERIFY_SERVICE_SID"):
    os.environ.pop(k, None)

import httpx  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import otp_service  # noqa: E402
from app.auth import create_access_token  # noqa: E402
from app.main import app  # noqa: E402


class ReportFixes(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ctx = TestClient(app)
        cls.client = cls.ctx.__enter__()

    @classmethod
    def tearDownClass(cls):
        cls.ctx.__exit__(None, None, None)

    def setUp(self):
        otp_service._send_log.clear()

    def _sign_in(self, email):
        code = self.client.post("/api/auth/otp/request", json={"phone": email}).json()["otp_demo"]
        res = self.client.post("/api/auth/otp/verify", json={"phone": email, "otp": code})
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()

    # F2
    def test_email_send_failure_shows_clear_message(self):
        failed = httpx.Response(403, text='{"message":"You can only send testing emails"}')
        with mock.patch.object(otp_service, "RESEND_API_KEY", "re_test"), \
                mock.patch("httpx.AsyncClient.post", return_value=failed):
            res = self.client.post("/api/auth/otp/request", json={"phone": "f2@example.org"})
        self.assertEqual(res.status_code, 502)
        self.assertEqual(res.json()["detail"], "Couldn't send the code, try again.")

    # F3
    def test_resend_replaces_code_and_limits_to_five_resends(self):
        email = "f3@example.org"
        first = self.client.post("/api/auth/otp/request", json={"phone": email}).json()["otp_demo"]
        second = self.client.post("/api/auth/otp/request", json={"phone": email}).json()["otp_demo"]
        if first != second:
            bad = self.client.post("/api/auth/otp/verify", json={"phone": email, "otp": first})
            self.assertEqual(bad.status_code, 401)
        for _ in range(4):
            self.assertEqual(self.client.post("/api/auth/otp/request", json={"phone": email}).status_code, 200)
        blocked = self.client.post("/api/auth/otp/request", json={"phone": email})
        self.assertEqual(blocked.status_code, 429)
        self.assertIn("Too many codes", blocked.json()["detail"])

    # F4
    def test_exit_impersonation_returns_admin_session_even_after_log_off(self):

        admin_tok = self._sign_in("f4-admin@example.org")["token"]
        target_tok = self._sign_in("f4-target@example.org")["token"]
        admin_id = self.client.get("/api/auth/me", headers={"Authorization": f"Bearer {admin_tok}"}).json()["id"]
        target_id = self.client.get("/api/auth/me", headers={"Authorization": f"Bearer {target_tok}"}).json()["id"]


        import sqlite3
        db = sqlite3.connect(os.environ["DATABASE_PATH"])
        sid = db.execute("INSERT INTO impersonation_sessions (impersonator_id, target_user_id) VALUES (?, ?)",
                         (admin_id, target_id)).lastrowid
        db.commit()
        imp_tok = create_access_token(target_id, impersonator=admin_id, session_id=sid, hours=24)
        hdr = {"Authorization": f"Bearer {imp_tok}"}
        self.assertEqual(self.client.get("/api/auth/me", headers=hdr).json()["id"], target_id)

        # Back to own account without ending it: impersonation keeps working.
        res = self.client.post("/api/impersonation/exit", json={"end": False}, headers=hdr)
        self.assertEqual(res.status_code, 200, res.text)
        own = {"Authorization": f"Bearer {res.json()['token']}"}
        self.assertEqual(self.client.get("/api/auth/me", headers=own).json()["id"], admin_id)
        self.assertEqual(self.client.get("/api/auth/me", headers=hdr).status_code, 200)

        # Logged off from the user's side: the token stops working, but exit still restores the admin.
        db.execute("UPDATE impersonation_sessions SET revoked_at = CURRENT_TIMESTAMP WHERE id = ?", (sid,))
        db.commit()
        gone = self.client.get("/api/auth/me", headers=hdr)
        self.assertEqual((gone.status_code, gone.json()["detail"]), (401, "This impersonation was logged off"))
        res = self.client.post("/api/impersonation/exit", json={"end": True}, headers=hdr)
        self.assertEqual(res.status_code, 200, res.text)
        own = {"Authorization": f"Bearer {res.json()['token']}"}
        self.assertEqual(self.client.get("/api/auth/me", headers=own).json()["id"], admin_id)

        # end=True logs a live impersonation off.
        sid2 = db.execute("INSERT INTO impersonation_sessions (impersonator_id, target_user_id) VALUES (?, ?)",
                          (admin_id, target_id)).lastrowid
        db.commit()
        hdr2 = {"Authorization": f"Bearer {create_access_token(target_id, impersonator=admin_id, session_id=sid2, hours=24)}"}
        self.assertEqual(self.client.post("/api/impersonation/exit", json={"end": True}, headers=hdr2).status_code, 200)
        self.assertEqual(self.client.get("/api/auth/me", headers=hdr2).status_code, 401)

        # A normal (non-impersonation) token can't use it.
        self.assertEqual(self.client.post("/api/impersonation/exit", json={"end": True}, headers=own).status_code, 400)
        db.close()


if __name__ == "__main__":
    unittest.main()
