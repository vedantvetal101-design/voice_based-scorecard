#!/usr/bin/env python3
"""
Voice-Based Cricket Scoreboard Backend (Python 3 stdlib only).

Features:
- Multi-match support with unique 6-character Match Codes (e.g. K7M9QX).
- Separate salted PBKDF2-HMAC-SHA256 hashed Match Password (for Audience)
  and optional Umpire Password (so the creator can rejoin as Umpire from
  another device without giving Umpire access to Audience members).
- Strict HttpOnly session cookies enforcing:
    * Only the Umpire who started the match can update, restart, manage
      audience, or end the match (403 Forbidden for everyone else).
    * Audience members join with Code + Password and are strictly read-only.
- Per-match Server-Sent Events (SSE) on /api/events for instant live updates
  and real-time Online / Invited viewer tracking.
"""

import hashlib
import hmac
import json
import mimetypes
import os
import queue
import secrets
import threading
import time
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

PORT = int(os.environ.get("PORT", "8765"))
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATE_FILE = os.environ.get("STATE_FILE", os.path.join(BASE_DIR, "match_state.json"))
COOKIE_NAME = "vbcs_session"
CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # omits ambiguous 0/O/1/I

ALLOWED_STATIC = {
    "/": "index.html",
    "/index.html": "index.html",
    "/styles.css": "styles.css",
    "/engine.js": "engine.js",
    "/data.js": "data.js",
    "/app.js": "app.js",
}


def make_password_hash(password: str, salt: str | None = None) -> tuple[str, str]:
    pw = (password or "").strip()
    if not pw:
        return "", ""
    s = salt or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", pw.encode("utf-8"), s.encode("utf-8"), 100_000)
    return s, dk.hex()


def verify_password(password: str, salt: str, expected_hex: str) -> bool:
    if not expected_hex:
        return True
    if not password:
        return False
    _, actual_hex = make_password_hash(password, salt)
    return hmac.compare_digest(actual_hex, expected_hex)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def parse_session_cookie(raw_cookie: str | None) -> tuple[str, str, str]:
    """Returns (match_code, role, token) or ('', '', '')."""
    if not raw_cookie:
        return "", "", ""
    parts = raw_cookie.split(":", 2)
    if len(parts) != 3:
        return "", "", ""
    code, role, token = parts
    return code.upper().strip(), role.strip(), token.strip()


class MatchStore:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.matches: dict[str, dict] = {}
        self.subscribers: dict[str, set[queue.Queue]] = {}
        self.active_viewers: dict[str, dict[str, int]] = {}
        self._load()

    def _load(self) -> None:
        if not os.path.exists(STATE_FILE):
            return
        try:
            with open(STATE_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict) and isinstance(data.get("matches"), dict):
                self.matches = data["matches"]
        except Exception:
            self.matches = {}

    def _save_locked(self) -> None:
        tmp = STATE_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"matches": self.matches}, f)
        os.replace(tmp, STATE_FILE)

    def _generate_code_locked(self) -> str:
        for _ in range(50):
            code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(6))
            if code not in self.matches:
                return code
        return secrets.token_hex(4).upper()

    def _is_umpire_locked(self, match: dict, sess_code: str, sess_role: str, sess_token: str) -> bool:
        if sess_role != "umpire" or sess_code != match.get("code") or not sess_token:
            return False
        stored_hash = match.get("umpire_token_hash") or ""
        return bool(stored_hash) and hmac.compare_digest(hash_token(sess_token), stored_hash)

    def _audience_list_locked(self, code: str, match: dict, include_contact: bool) -> list[dict]:
        online_map = self.active_viewers.get(code, {})
        items = []
        for entry in match.get("audience", []):
            vid = entry.get("id", "")
            item = {
                "id": vid,
                "name": entry.get("name", "Viewer"),
                "online": online_map.get(vid, 0) > 0,
                "addedAt": entry.get("addedAt", ""),
            }
            if include_contact:
                item["contact"] = entry.get("contact", "")
            items.append(item)
        return items

    def _snapshot_locked(
        self,
        code: str,
        match: dict,
        is_umpire: bool = False,
        viewer_id: str = "",
    ) -> dict:
        online_map = self.active_viewers.get(code, {})
        online_count = sum(1 for v in online_map.values() if v > 0)
        viewer_name = None
        if viewer_id:
            found = next((a for a in match.get("audience", []) if a.get("id") == viewer_id), None)
            if found:
                viewer_name = found.get("name")
        return {
            "hasActiveMatch": True,
            "matchCode": code,
            "umpireName": match.get("umpire_name") or "Umpire",
            "hasMatchPassword": bool(match.get("match_pw_hash")),
            "hasUmpirePassword": bool(match.get("umpire_pw_hash")),
            "version": int(match.get("version", 0)),
            "state": match.get("state"),
            "audience": self._audience_list_locked(code, match, include_contact=is_umpire),
            "audienceCount": len(match.get("audience", [])),
            "onlineCount": online_count,
            "isUmpire": is_umpire,
            "role": "umpire" if is_umpire else "audience",
            "viewerId": viewer_id or None,
            "viewerName": viewer_name,
        }

    def _broadcast_locked(self, code: str, payload: dict | None = None) -> None:
        if payload is None:
            match = self.matches.get(code)
            if not match:
                return
            msg_dict = self._snapshot_locked(code, match, is_umpire=False)
            # Remove viewer-specific role flags from broadcast so clients keep their own role
            msg_dict.pop("isUmpire", None)
            msg_dict.pop("role", None)
            msg_dict.pop("viewerId", None)
            msg_dict.pop("viewerName", None)
            msg = json.dumps(msg_dict)
        else:
            msg = json.dumps(payload)

        subs = self.subscribers.get(code, set())
        dead = []
        for q in subs:
            try:
                q.put_nowait(msg)
            except queue.Full:
                dead.append(q)
        for q in dead:
            subs.discard(q)

    def get_session(self, raw_cookie: str | None) -> dict:
        sess_code, sess_role, sess_token = parse_session_cookie(raw_cookie)
        with self.lock:
            if not sess_code or sess_code not in self.matches:
                return {
                    "hasActiveMatch": False,
                    "role": "none",
                    "isUmpire": False,
                    "matchCode": None,
                    "activeMatchCount": len(self.matches),
                    "state": None,
                }
            match = self.matches[sess_code]
            is_ump = self._is_umpire_locked(match, sess_code, sess_role, sess_token)
            viewer_id = sess_token if (sess_role == "audience" and not is_ump) else ""
            snap = self._snapshot_locked(sess_code, match, is_umpire=is_ump, viewer_id=viewer_id)
            snap["activeMatchCount"] = len(self.matches)
            return snap

    def create_match(
        self,
        umpire_name: str,
        match_password: str,
        umpire_password: str,
        state: dict,
    ) -> tuple[bool, int, dict, str]:
        clean_name = (umpire_name or "Umpire").strip()[:40] or "Umpire"
        mpw = (match_password or "").strip()
        upw = (umpire_password or "").strip()

        if mpw and len(mpw) < 4:
            return False, 400, {"ok": False, "error": "Match password must be at least 4 characters (or leave blank for open audience access)."}, ""
        if upw and len(upw) < 4:
            return False, 400, {"ok": False, "error": "Umpire password must be at least 4 characters (or leave blank for this browser only)."}, ""

        mpw_salt, mpw_hash = make_password_hash(mpw)
        upw_salt, upw_hash = make_password_hash(upw)
        umpire_token = secrets.token_urlsafe(32)

        with self.lock:
            code = self._generate_code_locked()
            match = {
                "code": code,
                "umpire_name": clean_name,
                "umpire_token_hash": hash_token(umpire_token),
                "match_pw_salt": mpw_salt,
                "match_pw_hash": mpw_hash,
                "umpire_pw_salt": upw_salt,
                "umpire_pw_hash": upw_hash,
                "created_at": time.strftime("%Y-%m-%d %H:%M"),
                "version": 1,
                "state": state,
                "audience": [],
            }
            self.matches[code] = match
            self._save_locked()
            snap = self._snapshot_locked(code, match, is_umpire=True)
            snap["ok"] = True
            cookie_val = f"{code}:umpire:{umpire_token}"
            return True, 200, snap, cookie_val

    def join_umpire(self, code: str, umpire_password: str, raw_cookie: str | None) -> tuple[bool, int, dict, str | None]:
        clean_code = (code or "").upper().strip()
        if not clean_code:
            return False, 400, {"ok": False, "error": "Please enter the Match Code."}, None

        sess_code, sess_role, sess_token = parse_session_cookie(raw_cookie)
        with self.lock:
            match = self.matches.get(clean_code)
            if not match:
                return False, 404, {"ok": False, "error": f"Match code '{clean_code}' not found."}, None

            # Already holding the valid Umpire cookie for this match
            if self._is_umpire_locked(match, sess_code, sess_role, sess_token):
                snap = self._snapshot_locked(clean_code, match, is_umpire=True)
                snap["ok"] = True
                return True, 200, snap, None

            # Check separate Umpire password if one was configured
            upw_hash = match.get("umpire_pw_hash") or ""
            if not upw_hash:
                return (
                    False,
                    403,
                    {
                        "ok": False,
                        "error": f"Only the browser that started match {clean_code} ({match.get('umpire_name')}) can control it as Umpire.",
                    },
                    None,
                )

            if not verify_password((umpire_password or "").strip(), match.get("umpire_pw_salt", ""), upw_hash):
                return False, 403, {"ok": False, "error": "Incorrect Umpire password for this match."}, None

            # Re-issue a valid session cookie for the authenticated Umpire (keeps same stored hash)
            new_token = secrets.token_urlsafe(32)
            match["umpire_token_hash"] = hash_token(new_token)
            self._save_locked()
            snap = self._snapshot_locked(clean_code, match, is_umpire=True)
            snap["ok"] = True
            return True, 200, snap, f"{clean_code}:umpire:{new_token}"

    def join_audience(self, code: str, password: str, viewer_name: str) -> tuple[bool, int, dict, str]:
        clean_code = (code or "").upper().strip()
        clean_name = (viewer_name or "Guest").strip()[:48] or "Guest"
        if not clean_code:
            return False, 400, {"ok": False, "error": "Please enter the Match Code."}, ""

        with self.lock:
            match = self.matches.get(clean_code)
            if not match:
                return False, 404, {"ok": False, "error": f"Match code '{clean_code}' not found."}, ""

            mpw_hash = match.get("match_pw_hash") or ""
            if mpw_hash and not verify_password((password or "").strip(), match.get("match_pw_salt", ""), mpw_hash):
                return False, 403, {"ok": False, "error": "Incorrect match password. Ask the Umpire for the right password."}, ""

            viewer_id = secrets.token_urlsafe(7)
            viewer = {
                "id": viewer_id,
                "name": clean_name,
                "contact": "Joined via code",
                "addedAt": time.strftime("%H:%M"),
            }
            match.setdefault("audience", []).append(viewer)
            if len(match["audience"]) > 150:
                match["audience"] = match["audience"][-150:]
            match["version"] = int(match.get("version", 0)) + 1
            self._save_locked()
            self._broadcast_locked(clean_code)
            snap = self._snapshot_locked(clean_code, match, is_umpire=False, viewer_id=viewer_id)
            snap["ok"] = True
            cookie_val = f"{clean_code}:audience:{viewer_id}"
            return True, 200, snap, cookie_val

    def update_state(self, raw_cookie: str | None, state: dict) -> tuple[bool, int, dict]:
        sess_code, sess_role, sess_token = parse_session_cookie(raw_cookie)
        with self.lock:
            match = self.matches.get(sess_code)
            if not match:
                return False, 409, {"ok": False, "error": "No active match found for your session."}
            if not self._is_umpire_locked(match, sess_code, sess_role, sess_token):
                return (
                    False,
                    403,
                    {
                        "ok": False,
                        "error": f"Read-only access: only the Umpire ({match.get('umpire_name')}) can update this match.",
                    },
                )
            match["state"] = state
            match["version"] = int(match.get("version", 0)) + 1
            self._save_locked()
            self._broadcast_locked(sess_code)
            snap = self._snapshot_locked(sess_code, match, is_umpire=True)
            snap["ok"] = True
            return True, 200, snap

    def restart_match(self, raw_cookie: str | None, umpire_name: str, state: dict) -> tuple[bool, int, dict]:
        sess_code, sess_role, sess_token = parse_session_cookie(raw_cookie)
        with self.lock:
            match = self.matches.get(sess_code)
            if not match:
                return False, 404, {"ok": False, "error": "Match not found."}
            if not self._is_umpire_locked(match, sess_code, sess_role, sess_token):
                return (
                    False,
                    403,
                    {"ok": False, "error": f"Only the Umpire ({match.get('umpire_name')}) can restart this match."},
                )
            if umpire_name:
                match["umpire_name"] = umpire_name.strip()[:40] or match["umpire_name"]
            match["state"] = state
            match["version"] = int(match.get("version", 0)) + 1
            self._save_locked()
            self._broadcast_locked(sess_code)
            snap = self._snapshot_locked(sess_code, match, is_umpire=True)
            snap["ok"] = True
            return True, 200, snap

    def end_match(self, raw_cookie: str | None) -> tuple[bool, int, dict]:
        sess_code, sess_role, sess_token = parse_session_cookie(raw_cookie)
        with self.lock:
            match = self.matches.get(sess_code)
            if not match:
                return False, 404, {"ok": False, "error": "Match not found."}
            if not self._is_umpire_locked(match, sess_code, sess_role, sess_token):
                return (
                    False,
                    403,
                    {"ok": False, "error": f"Only the Umpire ({match.get('umpire_name')}) can end this match."},
                )
            self._broadcast_locked(sess_code, {"hasActiveMatch": False, "matchEnded": True, "matchCode": sess_code})
            self.matches.pop(sess_code, None)
            self.active_viewers.pop(sess_code, None)
            self._save_locked()
            return True, 200, {"ok": True, "hasActiveMatch": False, "role": "none", "isUmpire": False}

    def add_audience(self, raw_cookie: str | None, name: str, contact: str = "") -> tuple[bool, int, dict]:
        clean_name = (name or "").strip()[:48]
        clean_contact = (contact or "").strip()[:64]
        if not clean_name:
            return False, 400, {"ok": False, "error": "Please enter the audience member's name."}
        sess_code, sess_role, sess_token = parse_session_cookie(raw_cookie)
        with self.lock:
            match = self.matches.get(sess_code)
            if not match:
                return False, 409, {"ok": False, "error": "No active match found."}
            if not self._is_umpire_locked(match, sess_code, sess_role, sess_token):
                return (
                    False,
                    403,
                    {"ok": False, "error": f"Only the Umpire ({match.get('umpire_name')}) can add audience members."},
                )
            viewer = {
                "id": secrets.token_urlsafe(7),
                "name": clean_name,
                "contact": clean_contact,
                "addedAt": time.strftime("%H:%M"),
            }
            match.setdefault("audience", []).append(viewer)
            match["version"] = int(match.get("version", 0)) + 1
            self._save_locked()
            self._broadcast_locked(sess_code)
            snap = self._snapshot_locked(sess_code, match, is_umpire=True)
            snap["ok"] = True
            snap["added"] = viewer
            return True, 200, snap

    def remove_audience(self, raw_cookie: str | None, viewer_id: str) -> tuple[bool, int, dict]:
        vid = (viewer_id or "").strip()
        sess_code, sess_role, sess_token = parse_session_cookie(raw_cookie)
        with self.lock:
            match = self.matches.get(sess_code)
            if not match:
                return False, 404, {"ok": False, "error": "Match not found."}
            if not self._is_umpire_locked(match, sess_code, sess_role, sess_token):
                return (
                    False,
                    403,
                    {"ok": False, "error": f"Only the Umpire ({match.get('umpire_name')}) can remove audience members."},
                )
            before = len(match.get("audience", []))
            match["audience"] = [a for a in match.get("audience", []) if a.get("id") != vid]
            if sess_code in self.active_viewers:
                self.active_viewers[sess_code].pop(vid, None)
            if len(match["audience"]) == before:
                return False, 404, {"ok": False, "error": "Audience member not found."}
            match["version"] = int(match.get("version", 0)) + 1
            self._save_locked()
            self._broadcast_locked(sess_code)
            snap = self._snapshot_locked(sess_code, match, is_umpire=True)
            snap["ok"] = True
            return True, 200, snap

    def subscribe(self, code: str, viewer_id: str = "") -> queue.Queue:
        q: queue.Queue = queue.Queue(maxsize=20)
        with self.lock:
            self.subscribers.setdefault(code, set()).add(q)
            if viewer_id and code in self.matches:
                if any(a.get("id") == viewer_id for a in self.matches[code].get("audience", [])):
                    omap = self.active_viewers.setdefault(code, {})
                    omap[viewer_id] = omap.get(viewer_id, 0) + 1
                    self._broadcast_locked(code)
        return q

    def unsubscribe(self, code: str, q: queue.Queue, viewer_id: str = "") -> None:
        with self.lock:
            subs = self.subscribers.get(code)
            if subs:
                subs.discard(q)
                if not subs:
                    self.subscribers.pop(code, None)
            if viewer_id and code in self.active_viewers:
                omap = self.active_viewers[code]
                curr = omap.get(viewer_id, 0)
                if curr <= 1:
                    omap.pop(viewer_id, None)
                else:
                    omap[viewer_id] = curr - 1
                self._broadcast_locked(code)


STORE = MatchStore()


class ScoreboardHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args) -> None:
        print(f"[vbcs] {self.address_string()} - {format % args}")

    def _get_cookie(self) -> str | None:
        cookie_hdr = self.headers.get("Cookie")
        if not cookie_hdr:
            return None
        cookie = SimpleCookie()
        try:
            cookie.load(cookie_hdr)
        except Exception:
            return None
        morsel = cookie.get(COOKIE_NAME)
        return morsel.value if morsel else None

    def _send_json(self, code: int, payload: dict, extra_headers: list[tuple[str, str]] | None = None) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for k, v in extra_headers:
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict | None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length < 0 or length > 2_000_000:
                return None
            raw = self.rfile.read(length) if length > 0 else b"{}"
            data = json.loads(raw.decode("utf-8"))
            return data if isinstance(data, dict) else None
        except Exception:
            return None

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        if path in ("/api/session", "/api/match"):
            self._send_json(200, STORE.get_session(self._get_cookie()))
            return

        if path == "/api/events":
            qs = parse_qs(parsed.query)
            raw_cookie = self._get_cookie()
            sess_code, sess_role, sess_token = parse_session_cookie(raw_cookie)
            code = (qs.get("code") or [sess_code])[0].upper().strip()
            viewer_id = (qs.get("viewer") or [sess_token if sess_role == "audience" else ""])[0].strip()
            self._handle_sse(code, viewer_id, raw_cookie)
            return

        filename = ALLOWED_STATIC.get(path)
        if not filename:
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

        full_path = os.path.join(BASE_DIR, filename)
        if not os.path.isfile(full_path):
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

        with open(full_path, "rb") as f:
            content = f.read()
        ctype, _ = mimetypes.guess_type(full_path)
        self.send_response(200)
        self.send_header("Content-Type", f"{ctype or 'application/octet-stream'}; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(content)

    def _handle_sse(self, code: str, viewer_id: str, raw_cookie: str | None) -> None:
        if not code:
            self.send_response(400)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self.end_headers()

        q = STORE.subscribe(code, viewer_id)
        try:
            init = json.dumps(STORE.get_session(raw_cookie))
            self.wfile.write(f"data: {init}\n\n".encode("utf-8"))
            self.wfile.flush()

            while True:
                try:
                    msg = q.get(timeout=15)
                    self.wfile.write(f"data: {msg}\n\n".encode("utf-8"))
                    self.wfile.flush()
                except queue.Empty:
                    self.wfile.write(b": keepalive\n\n")
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            STORE.unsubscribe(code, q, viewer_id)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        raw_cookie = self._get_cookie()

        if path == "/api/match/create":
            data = self._read_json()
            if not data or not isinstance(data.get("state"), dict):
                self._send_json(400, {"ok": False, "error": "Invalid match state payload."})
                return
            ok, code, body, cookie_val = STORE.create_match(
                str(data.get("umpireName", "Umpire")),
                str(data.get("matchPassword", "")),
                str(data.get("umpirePassword", "")),
                data["state"],
            )
            headers = [("Set-Cookie", f"{COOKIE_NAME}={cookie_val}; Path=/; HttpOnly; SameSite=Lax")] if cookie_val else []
            self._send_json(code, body, headers)
            return

        if path == "/api/match/join-umpire":
            data = self._read_json()
            if not data:
                self._send_json(400, {"ok": False, "error": "Invalid payload."})
                return
            ok, code, body, new_cookie = STORE.join_umpire(
                str(data.get("code", "")),
                str(data.get("umpirePassword", "")),
                raw_cookie,
            )
            headers = [("Set-Cookie", f"{COOKIE_NAME}={new_cookie}; Path=/; HttpOnly; SameSite=Lax")] if new_cookie else []
            self._send_json(code, body, headers)
            return

        if path == "/api/match/join-audience":
            data = self._read_json()
            if not data:
                self._send_json(400, {"ok": False, "error": "Invalid payload."})
                return
            ok, code, body, cookie_val = STORE.join_audience(
                str(data.get("code", "")),
                str(data.get("password", "")),
                str(data.get("viewerName", "Guest")),
            )
            headers = [("Set-Cookie", f"{COOKIE_NAME}={cookie_val}; Path=/; HttpOnly; SameSite=Lax")] if cookie_val else []
            self._send_json(code, body, headers)
            return

        if path == "/api/match/leave":
            self._send_json(
                200,
                {"ok": True, "hasActiveMatch": False, "role": "none", "isUmpire": False},
                [("Set-Cookie", f"{COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0")],
            )
            return

        if path == "/api/match/restart":
            data = self._read_json()
            if not data or not isinstance(data.get("state"), dict):
                self._send_json(400, {"ok": False, "error": "Invalid payload."})
                return
            ok, code, body = STORE.restart_match(raw_cookie, str(data.get("umpireName", "")), data["state"])
            self._send_json(code, body)
            return

        if path == "/api/match/state":
            data = self._read_json()
            if not data or not isinstance(data.get("state"), dict):
                self._send_json(400, {"ok": False, "error": "Invalid match state payload."})
                return
            ok, code, body = STORE.update_state(raw_cookie, data["state"])
            self._send_json(code, body)
            return

        if path == "/api/match/end":
            ok, code, body = STORE.end_match(raw_cookie)
            headers = [("Set-Cookie", f"{COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0")] if ok else []
            self._send_json(code, body, headers)
            return

        if path == "/api/audience/add":
            data = self._read_json()
            if not data:
                self._send_json(400, {"ok": False, "error": "Invalid payload."})
                return
            ok, code, body = STORE.add_audience(raw_cookie, str(data.get("name", "")), str(data.get("contact", "")))
            self._send_json(code, body)
            return

        if path == "/api/audience/remove":
            data = self._read_json()
            if not data:
                self._send_json(400, {"ok": False, "error": "Invalid payload."})
                return
            ok, code, body = STORE.remove_audience(raw_cookie, str(data.get("id", "")))
            self._send_json(code, body)
            return

        self._send_json(404, {"ok": False, "error": "Endpoint not found."})


def main() -> None:
    server = ThreadingHTTPServer(("0.0.0.0", PORT), ScoreboardHandler)
    print(f"Voice Based Cricket Scoreboard server running on http://localhost:{PORT}/")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down server.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
