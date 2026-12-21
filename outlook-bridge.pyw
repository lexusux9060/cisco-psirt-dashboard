"""Cisco PSIRT Windows-only Outlook draft connector (Python standard library).

The listener is bound to loopback. Only the dashboard's HTTPS origin can
request an unsent, recipient-free PSIRT draft with one PDF. No general file,
command, mail-send, or network API is exposed.
"""
import argparse
import email.policy
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
import urllib.request
import uuid
from email.message import EmailMessage
from email.parser import BytesParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ORIGIN = "https://lexusux9060.github.io"
HOST = "127.0.0.1"
PORT = 32144
PROTOCOL = 1
MAX_MESSAGE = 16 * 1024 * 1024
MAX_PDF = 10 * 1024 * 1024
RUN_NAME = "CiscoPSIRTOutlookBridge"
RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
SUBJECT_PATTERN = re.compile(r"Cisco PSIRT 安全公告週報(?: \d{4}-\d{2}-\d{2} 至 \d{4}-\d{2}-\d{2})?")
FILENAME_PATTERN = re.compile(r"Cisco-PSIRT-(?:\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}|report)\.pdf")


def app_dir():
    return Path(os.environ["LOCALAPPDATA"]) / "CiscoPSIRT-OutlookBridge"


def outlook_path():
    for name in ("ProgramFiles", "ProgramFiles(x86)"):
        root = os.environ.get(name)
        if root:
            candidate = Path(root) / "Microsoft Office" / "root" / "Office16" / "OUTLOOK.EXE"
            if candidate.is_file():
                return candidate
    raise FileNotFoundError("Outlook Classic was not found")


def safe_message(raw):
    """Reconstruct only the expected plain text + PDF MIME parts."""
    if not 0 < len(raw) <= MAX_MESSAGE:
        raise ValueError("Message too large or empty")
    message = BytesParser(policy=email.policy.default).parsebytes(raw)
    if (message.defects or message.get("X-Unsent") != "1" or
            any(message.get_all(name) for name in ("To", "Cc", "Bcc", "From", "Sender", "Reply-To")) or
            message.get_content_type() != "multipart/mixed"):
        raise ValueError("Unexpected draft envelope")
    subject = str(message.get("Subject", ""))
    if not SUBJECT_PATTERN.fullmatch(subject):
        raise ValueError("Unexpected subject")
    parts = list(message.iter_parts())
    if len(parts) != 2 or parts[0].get_content_type() != "text/plain":
        raise ValueError("Expected one message body and one PDF")
    body = parts[0].get_content()
    if not isinstance(body, str) or len(body) > 16000 or "\x00" in body:
        raise ValueError("Invalid message body")
    part = parts[1]
    filename = part.get_filename() or ""
    pdf = part.get_payload(decode=True)
    if (part.get_content_type() != "application/pdf" or
            part.get_content_disposition() != "attachment" or
            not FILENAME_PATTERN.fullmatch(filename) or
            not isinstance(pdf, bytes) or not 0 < len(pdf) <= MAX_PDF or
            not pdf.startswith(b"%PDF-") or b"%%EOF" not in pdf[-4096:]):
        raise ValueError("Invalid PDF attachment")

    draft = EmailMessage(policy=email.policy.SMTP)
    draft["X-Unsent"] = "1"
    draft["Subject"] = subject
    draft.set_content(body, charset="utf-8")
    draft.add_attachment(pdf, maintype="application", subtype="pdf", filename=filename)
    return draft.as_bytes()


def launch_outlook(raw):
    exe = outlook_path()
    directory = app_dir() / "drafts"
    directory.mkdir(parents=True, exist_ok=True)
    # These internal, unsent messages are temporary. Never place them in
    # Downloads or accept a file path supplied by the web client.
    for old in directory.glob("draft-*.eml"):
        try:
            if old.is_file() and time.time() - old.stat().st_mtime > 86400:
                old.unlink()
        except OSError:
            pass
    path = directory / ("draft-" + uuid.uuid4().hex + ".eml")
    with path.open("xb") as stream:
        stream.write(raw)
    try:
        subprocess.Popen([str(exe), "/eml", str(path)], cwd=str(exe.parent))
    except OSError:
        path.unlink(missing_ok=True)
        raise


class BridgeServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, opener=launch_outlook, origin=ORIGIN):
        super().__init__(address, Handler)
        self.opener = opener
        self.origin = origin
        self.token = secrets.token_urlsafe(32)
        self.recent = {}
        self.lock = threading.Lock()

    def open_once(self, request_id, raw):
        with self.lock:
            now = time.monotonic()
            self.recent = {key: stamp for key, stamp in self.recent.items() if now - stamp < 300}
            if request_id in self.recent:
                return
            self.opener(raw)
            self.recent[request_id] = now


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(12)

    def log_message(self, *_args):
        # Never record report bodies, attachment names or session tokens.
        pass

    def authorized_origin(self):
        return (self.headers.get("Origin") == self.server.origin and
                self.headers.get("Host") == f"{HOST}:{self.server.server_port}")

    def reply(self, status, value=None):
        body = json.dumps(value, ensure_ascii=False).encode("utf-8") if value is not None else b""
        self.send_response(status)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if self.authorized_origin():
            self.send_header("Access-Control-Allow-Origin", self.server.origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-PSIRT-Token, X-PSIRT-Request")
            self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def do_OPTIONS(self):
        if self.authorized_origin() and self.path in ("/health", "/draft"):
            self.reply(204)
        else:
            self.reply(403, {"error": "origin"})

    def do_GET(self):
        if not self.authorized_origin():
            self.reply(403, {"error": "origin"})
        elif self.path != "/health":
            self.reply(404, {"error": "route"})
        else:
            self.reply(200, {"protocol": PROTOCOL, "token": self.server.token})

    def do_POST(self):
        if (not self.authorized_origin() or self.path != "/draft" or
                not secrets.compare_digest(self.headers.get("X-PSIRT-Token", ""), self.server.token)):
            self.reply(403, {"error": "origin_or_token"})
            return
        request_id = self.headers.get("X-PSIRT-Request", "")
        if not re.fullmatch(r"[a-f0-9-]{36}", request_id) or self.headers.get_content_type() != "message/rfc822":
            self.reply(400, {"error": "format"})
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            size = 0
        if self.headers.get("Transfer-Encoding") or not 0 < size <= MAX_MESSAGE:
            self.reply(413, {"error": "size"})
            return
        try:
            raw = self.rfile.read(size)
            if len(raw) != size:
                raise ValueError("Incomplete input")
            draft = safe_message(raw)
            self.server.open_once(request_id, draft)
        except (ValueError, UnicodeError, TypeError):
            self.reply(400, {"error": "invalid_draft"})
            return
        except FileNotFoundError:
            self.reply(503, {"error": "outlook_missing"})
            return
        except OSError:
            self.reply(503, {"error": "outlook_launch"})
            return
        self.reply(202, {"opened": True, "protocol": PROTOCOL})


def health():
    request = urllib.request.Request(f"http://{HOST}:{PORT}/health", headers={"Origin": ORIGIN})
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(request, timeout=2) as response:
            return json.load(response).get("protocol") == PROTOCOL
    except (OSError, ValueError):
        return False


def serve():
    directory = app_dir()
    directory.mkdir(parents=True, exist_ok=True)
    stop = directory / "stop.request"
    with BridgeServer((HOST, PORT)) as server:
        server.timeout = 0.5
        while not stop.exists():
            server.handle_request()


def install():
    import winreg

    outlook_path()
    directory = app_dir()
    directory.mkdir(parents=True, exist_ok=True)
    destination = directory / "outlook-bridge.pyw"
    stop = directory / "stop.request"
    if health():
        stop.touch()
        for _ in range(30):
            if not health():
                break
            time.sleep(0.3)
        else:
            raise RuntimeError("Previous connector is still running")
    stop.unlink(missing_ok=True)
    source = Path(__file__).resolve()
    if source != destination.resolve():
        shutil.copyfile(source, destination)
    pythonw = Path(sys.executable).with_name("pythonw.exe")
    if not pythonw.is_file():
        raise FileNotFoundError("pythonw.exe could not be found")
    command = [str(pythonw), str(destination), "--serve"]
    subprocess.Popen(command, cwd=str(directory), creationflags=subprocess.CREATE_NO_WINDOW)
    for _ in range(25):
        time.sleep(0.3)
        if health():
            with winreg.CreateKey(winreg.HKEY_CURRENT_USER, RUN_KEY) as key:
                winreg.SetValueEx(key, RUN_NAME, 0, winreg.REG_SZ, subprocess.list2cmdline(command))
            return
    raise RuntimeError("Connector did not start")


def uninstall():
    import winreg

    directory = app_dir()
    if directory.is_dir():
        (directory / "stop.request").touch()
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY, 0, winreg.KEY_SET_VALUE) as key:
        try:
            winreg.DeleteValue(key, RUN_NAME)
        except FileNotFoundError:
            pass


def main():
    parser = argparse.ArgumentParser(description="Cisco PSIRT Outlook connector")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--serve", action="store_true")
    modes.add_argument("--install", action="store_true")
    modes.add_argument("--uninstall", action="store_true")
    modes.add_argument("--status", action="store_true")
    args = parser.parse_args()
    if sys.platform != "win32":
        parser.error("Requires Windows and Outlook Classic")
    if args.serve:
        serve()
    elif args.status:
        print("ready" if health() else "not running")
    elif args.uninstall:
        uninstall()
    elif args.install:
        install()
        print("Cisco PSIRT Outlook connector ready")
    else:
        # Double-click installation is explicit and confined to this account.
        import ctypes
        dialog = ctypes.windll.user32.MessageBoxW
        if dialog(None, "安裝 Cisco PSIRT Outlook 連接程式？\n將在登入 Windows 後啟動本機服務，僅接受指定網站的未寄送郵件草稿。", "Cisco PSIRT", 0x24) == 6:
            try:
                install()
                dialog(None, "已啟用。請返回儀表板並點選以郵件分享。", "Cisco PSIRT", 0x40)
            except Exception as error:
                dialog(None, str(error), "Cisco PSIRT 安裝失敗", 0x10)


if __name__ == "__main__":
    main()
