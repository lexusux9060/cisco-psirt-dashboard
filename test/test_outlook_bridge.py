import importlib.machinery
import importlib.util
import http.client
import json
import threading
import unittest
import uuid
from email.message import EmailMessage
from email import policy
from email.parser import BytesParser
from pathlib import Path

path = Path(__file__).resolve().parents[1] / "outlook-bridge.pyw"
spec = importlib.util.spec_from_loader("outlook_bridge", importlib.machinery.SourceFileLoader("outlook_bridge", str(path)))
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)

PDF = b"%PDF-1.7\nsample body\n%%EOF\n"


def draft(recipient=None, filename="Cisco-PSIRT-2026-12-14_2026-12-20.pdf", pdf=PDF):
    msg = EmailMessage(policy=policy.SMTP)
    msg["X-Unsent"] = "1"
    msg["Subject"] = "Cisco PSIRT 安全公告週報 2026-12-14 至 2026-12-20"
    if recipient:
        msg["To"] = recipient
    msg.set_content("您好，請參閱附件。", charset="utf-8")
    msg.add_attachment(pdf, maintype="application", subtype="pdf", filename=filename)
    return msg.as_bytes()


class ConnectorTests(unittest.TestCase):
    def setUp(self):
        self.received = []
        self.server = bridge.BridgeServer((bridge.HOST, 0), self.received.append)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.port = self.server.server_port
        self.id = str(uuid.uuid4())

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def request(self, method, path, body=None, origin=bridge.ORIGIN, token=None, host=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=3)
        headers = {"Origin": origin, "Content-Type": "message/rfc822",
                   "X-PSIRT-Token": token if token is not None else self.server.token,
                   "X-PSIRT-Request": self.id}
        if host:
            headers["Host"] = host
        conn.request(method, path, body, headers)
        res = conn.getresponse()
        result = res.status, dict(res.getheaders()), res.read()
        conn.close()
        return result

    def test_origin_and_token(self):
        for method, route in [("OPTIONS", "/draft"), ("GET", "/health"), ("POST", "/draft")]:
            status, headers, _ = self.request(method, route, draft() if method == "POST" else None, origin="https://evil.example")
            self.assertEqual(status, 403)
            self.assertNotIn("Access-Control-Allow-Origin", headers)
        self.assertEqual(self.request("GET", "/health", host="evil.example")[0], 403)
        self.assertEqual(self.request("POST", "/draft", draft(), token="invalid")[0], 403)
        self.assertEqual(self.received, [])

    def test_draft_is_recipient_free_and_keeps_pdf(self):
        status, _, data = self.request("GET", "/health")
        token = json.loads(data)["token"]
        self.assertEqual(status, 200)
        self.assertEqual(self.request("POST", "/draft", draft(), token=token)[0], 202)
        self.assertEqual(self.request("POST", "/draft", draft(), token=token)[0], 202)
        self.assertEqual(len(self.received), 1)
        message = BytesParser(policy=policy.default).parsebytes(self.received[0])
        self.assertEqual(message["X-Unsent"], "1")
        self.assertIsNone(message["To"])
        self.assertIn("您好", message.get_body().get_content())
        self.assertEqual(next(message.iter_attachments()).get_payload(decode=True), PDF)

    def test_reject_recipient_and_bad_pdf(self):
        for raw in [draft(recipient="nobody@example.com"), draft(filename="../bad.pdf"), draft(pdf=b"bad")]:
            self.assertEqual(self.request("POST", "/draft", raw)[0], 400)
        self.assertEqual(self.received, [])


if __name__ == "__main__":
    unittest.main()
