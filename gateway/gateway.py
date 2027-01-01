#!/usr/bin/env python3
"""Key checker for sharing a local model. Runs on the computer that has the model, listens only on 127.0.0.1.

  gateway.py serve [--funnel | --tailnet] [--port 8099] [--model-port 8094]   check keys, pass allowed calls to the model
  gateway.py add NAME | remove NAME | list  manage keys (only a hash of each key is stored)

llm-fleet adds --keys-from-stdin: the key list then comes from the computer that started this, as a line "keys {...}"
each time it changes. It is kept in memory only, and keys.json here is ignored.

Only the calls in ALLOWED get through. Prompts and replies are never logged. While serving, it expects a line on
standard input at least every 90 seconds (the program that started it sends them) and otherwise takes itself offline.
"""
import hashlib, hmac, http.client, json, os, queue, re, secrets, shutil, socketserver, subprocess, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
KEYS, LOG = os.path.join(HERE, "keys.json"), os.path.join(HERE, "access.log")
PORT, MODEL_PORT = 8099, int(os.environ.get("MODEL_PORT", "8094"))
TAILSCALE = next((p for p in (shutil.which("tailscale"), r"C:\Program Files\Tailscale\tailscale.exe",
                  "/Applications/Tailscale.app/Contents/MacOS/Tailscale") if p and os.path.exists(p)), None)
ALLOWED = {("GET", "/v1/models"), ("POST", "/v1/chat/completions"), ("POST", "/v1/completions"),
           ("POST", "/v1/messages"), ("POST", "/v1/messages/count_tokens")}
ANY = "llm-fleet"   # model name that always means the model being shared, so apps keep working when it changes
MAX_BODY, MAX_WAITING, MAX_PER_KEY, KEEPALIVE = 20_000_000, 8, 3, 10


SENT = None         # with --keys-from-stdin: the key list received last


def load_keys():
    if SENT is not None:
        return SENT
    try:
        with open(KEYS, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return {}


def save_keys(k):
    with open(KEYS + ".tmp", "w", encoding="utf-8") as f:
        json.dump(k, f, indent=1)
    os.replace(KEYS + ".tmp", KEYS)


def who(key):
    h, found = hashlib.sha256(key.encode()).hexdigest(), None
    for name, v in load_keys().items():     # read every time, so a removed key stops working at once
        if hmac.compare_digest(h, v["sha256"]):
            found = name
    return found


def ask_model(path):
    c = http.client.HTTPConnection("127.0.0.1", MODEL_PORT, timeout=10)
    try:
        c.request("GET", path)
        return json.loads(c.getresponse().read())
    finally:
        c.close()


turn, state, waiting = threading.Lock(), threading.Lock(), {}


class Gone(Exception):
    pass


class H(BaseHTTPRequestHandler):
    protocol_version, server_version, sys_version, timeout = "HTTP/1.1", "gateway", "", 60

    def log_message(self, *a):
        pass

    def note(self, name, status, t0):
        with state, open(LOG, "a", encoding="utf-8") as f:
            f.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {name} {self.command} {self.path.split('?')[0][:60]!r} {status} {time.time()-t0:.1f}s\n")

    def reply(self, status, obj):
        b = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(b)
        self.close_connection = True

    def fail(self, status, msg):
        self.reply(status, {"type": "error", "error": {"type": "authentication_error" if status == 401 else "invalid_request_error", "message": msg}})

    def go(self):
        t0, path = time.time(), self.path.split("?")[0]
        auth = self.headers.get("Authorization", "")
        key = auth[7:].strip() if auth[:7].lower() == "bearer " else self.headers.get("x-api-key", "")
        name = who(key) if key else None
        try:
            if not name:
                self.note("-", 401, t0)
                return self.fail(401, "Missing or wrong API key.")
            if (self.command, path) not in ALLOWED:
                self.note(name, 404, t0)
                return self.fail(404, "Not available here.")
            if path == "/v1/models":
                st = self.models()
            else:
                n = self.headers.get("Content-Length", "")
                if not n.isdigit() or self.headers.get("Transfer-Encoding"):
                    return self.fail(411, "Content-Length is required.")
                if int(n) > MAX_BODY:
                    return self.fail(413, "Request too large.")
                body = self.rfile.read(int(n))
                try:
                    req = json.loads(body)
                    assert isinstance(req, dict)
                except Exception:
                    return self.fail(400, "The request is not valid JSON.")
                if req.get("model") == ANY:     # engines may refuse a name they do not know
                    try:
                        req["model"] = ask_model("/v1/models")["data"][0]["id"]
                    except Exception:
                        self.note(name, 503, t0)
                        return self.fail(503, "The model is not running.")
                    body = json.dumps(req).encode()
                st = self.forward(name, path, body, bool(req.get("stream")))
            self.note(name, st, t0)
        except (Gone, ConnectionError, TimeoutError):
            self.close_connection = True
            self.note(name or "-", "client-left", t0)

    do_GET = do_POST = do_PUT = do_DELETE = do_PATCH = do_OPTIONS = do_HEAD = go

    def models(self):
        try:
            data = ask_model("/v1/models")["data"]
            ids, ctx = [m["id"] for m in data], data[0].get("context_length")
            if not ctx:
                try:
                    p = ask_model("/props")
                    ctx = p.get("n_ctx") or p.get("default_generation_settings", {}).get("n_ctx")
                except Exception:
                    pass
        except Exception:
            self.fail(503, "The model is not running.")
            return 503
        self.reply(200, {"object": "list", "data": [{"id": i, "object": "model", "created": 0, "owned_by": "local", "context_length": ctx} for i in ids + [ANY] * (ANY not in ids)]})
        return 200

    def forward(self, name, path, body, stream):
        """A worker thread talks to the model; this thread talks to the client and keeps the line alive."""
        with state:
            if sum(waiting.values()) >= MAX_WAITING or waiting.get(name, 0) >= MAX_PER_KEY:
                busy = True
            else:
                busy = False
                waiting[name] = waiting.get(name, 0) + 1
        if busy:
            self.fail(429, "Too many requests are waiting. Try again shortly.")
            return 429
        q, gone, conn = queue.Queue(maxsize=256), threading.Event(), []

        def put(x):
            while not gone.is_set():
                try:
                    return q.put(x, timeout=1)
                except queue.Full:
                    pass

        def work():
            needs_turn = not path.endswith("count_tokens")
            got = False
            try:
                while needs_turn and not got:
                    if gone.is_set():
                        return
                    got = turn.acquire(timeout=1)
                c = http.client.HTTPConnection("127.0.0.1", MODEL_PORT, timeout=3600)
                conn.append(c)
                c.connect()
                if gone.is_set():
                    return
                c.request("POST", path, body, {"Content-Type": "application/json", "anthropic-version": "2023-06-01"})
                r = c.getresponse()
                put(("head", r.status, r.getheader("Content-Type", "application/json")))
                while not gone.is_set():
                    d = r.read1(65536)
                    if not d:
                        break
                    put(("data", d))
                put(("end",))
            except Exception as e:
                put(("error", type(e).__name__))
            finally:
                for c in conn:
                    c.close()
                if got:
                    turn.release()
                with state:
                    waiting[name] -= 1

        threading.Thread(target=work, daemon=True).start()
        started, status = False, 200

        def start(code, ctype):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()

        def chunk(d):
            self.wfile.write(b"%x\r\n%s\r\n" % (len(d), d))
            self.wfile.flush()

        idle = b": keep-alive\n\n" if stream else b" "      # both are ignored by clients
        try:
            while True:
                try:
                    m = q.get(timeout=KEEPALIVE)
                except queue.Empty:
                    if not started:
                        start(200, "text/event-stream" if stream else "application/json")
                        started = True
                    chunk(idle)
                    continue
                if m[0] == "head":
                    status = m[1]
                    if not started:
                        start(m[1], m[2])
                        started = True
                elif m[0] == "data":
                    chunk(m[1])
                elif m[0] == "end":
                    self.wfile.write(b"0\r\n\r\n")
                    return status
                else:
                    if not started:
                        self.fail(502, "The model did not answer.")
                    else:
                        e = json.dumps({"type": "error", "error": {"type": "api_error", "message": "The model stopped answering."}}).encode()
                        chunk(b"event: error\ndata: " + e + b"\n\n" if stream else e)
                        self.wfile.write(b"0\r\n\r\n")
                    return 502
        except OSError:
            raise Gone()
        finally:
            gone.set()
            for c in conn:       # stops the model working for someone who left
                try:
                    c.sock and c.sock.shutdown(2)
                except OSError:
                    pass


class Server(ThreadingHTTPServer):
    daemon_threads, allow_reuse_address, slots = True, False, threading.BoundedSemaphore(64)

    def server_bind(self):      # without the name lookup HTTPServer does here, which can take many seconds
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]

    def process_request(self, request, addr):
        if not self.slots.acquire(blocking=False):
            return self.shutdown_request(request)
        super().process_request(request, addr)

    def process_request_thread(self, request, addr):
        try:
            super().process_request_thread(request, addr)
        finally:
            self.slots.release()

    def handle_error(self, request, addr):
        pass


def serve(opts):
    global PORT, MODEL_PORT, SENT
    mode = "--funnel" if "--funnel" in opts else "--tailnet" if "--tailnet" in opts else ""
    if "--port" in opts:
        PORT = int(opts[opts.index("--port") + 1])
    if "--model-port" in opts:
        MODEL_PORT = int(opts[opts.index("--model-port") + 1])
    if mode and not TAILSCALE:
        sys.exit("gateway: Tailscale is not installed on this computer.")
    beat = [time.time()]
    if "--keys-from-stdin" in opts:
        SENT = {}       # nobody gets in until the list arrives

    def listen():
        global SENT
        for line in sys.stdin:
            beat[0] = time.time()
            if SENT is not None and line.startswith("keys "):
                try:
                    new = json.loads(line[5:])
                    SENT = {str(n): {"sha256": str(v["sha256"])} for n, v in new["keys"].items()}
                    print(f"gateway: using key list {new['id']}", flush=True)
                except Exception as e:      # not confirmed, so the sender reports it
                    print(f"gateway: could not read the key list ({type(e).__name__})", flush=True)
        beat[0] = 0
    srv = Server(("127.0.0.1", PORT), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    threading.Thread(target=listen, daemon=True).start()
    print(f"gateway: checking keys on 127.0.0.1:{PORT}", flush=True)
    ts = None
    if mode:    # foreground mode: Tailscale drops the address again when this process ends
        ts = subprocess.Popen([TAILSCALE, "funnel" if mode == "--funnel" else "serve", str(PORT)], stdin=subprocess.DEVNULL)
        try:
            dns = json.loads(subprocess.run([TAILSCALE, "status", "--json"], capture_output=True, timeout=15).stdout)["Self"]["DNSName"].rstrip(".")
            print(f"gateway: address https://{dns}/v1", flush=True)
        except Exception:
            pass
    try:
        while time.time() - beat[0] < 90 and (ts is None or ts.poll() is None):
            time.sleep(1)
        print("gateway: going offline", flush=True)
    finally:
        if ts and ts.poll() is None:
            ts.kill()
            ts.wait()


def main():
    a = sys.argv[1:]
    cmd = a[0] if a else ""
    if cmd == "serve":
        return serve(a[1:])
    keys = load_keys()
    if cmd == "list":
        for n, v in keys.items():
            print(f"{n}  (added {v['added']})")
        return print("No keys yet.") if not keys else None
    if cmd not in ("add", "remove") or len(a) != 2 or not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", a[1]):
        sys.exit("Use: add NAME, remove NAME or list. Names: letters, numbers, - and _ only.")
    if cmd == "remove":
        if a[1] not in keys:
            sys.exit(f"There is no key called {a[1]}.")
        del keys[a[1]]
        save_keys(keys)
        return print(f"Removed {a[1]}. That key no longer works.")
    if a[1] in keys:
        sys.exit(f"{a[1]} already has a key. Remove it first to make a new one.")
    key = "sk-local-" + secrets.token_urlsafe(32)
    keys[a[1]] = {"sha256": hashlib.sha256(key.encode()).hexdigest(), "added": time.strftime("%Y-%m-%d")}
    save_keys(keys)
    print(f"Key for {a[1]} (shown only once, save it now):\n{key}")


main()
