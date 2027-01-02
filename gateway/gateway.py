#!/usr/bin/env python3
"""Key checker for sharing a local model. Runs on the computer that has the model, listens only on 127.0.0.1.

  gateway.py serve [--funnel | --tailnet] [--port 8099] [--model-port 8094]   check keys, pass allowed calls to the model
  gateway.py add NAME | remove NAME | list  manage keys (only a hash of each key is stored)

llm-fleet adds --keys-from-stdin: the key list then comes from the computer that started this, as a line "keys {...}"
each time it changes. It is kept in memory only, and keys.json here is ignored.

A model started from another computer is run by this one alone, until it is told to stop:
  launch            reads a job from standard input and starts "host" so that it survives the end of the connection
  host MODEL        runs the model and, while it is shared, the key checker and the address
  attend ID MODEL   a connection to a running host: passes on key lists, "share" and "stop", and reports how it is doing

Only the calls in ALLOWED get through. Prompts and replies are never logged. While serving, it expects a line on
standard input at least every 90 seconds (the program that started it sends them) and otherwise takes itself offline.
"""
import hashlib, hmac, http.client, json, os, queue, re, secrets, shutil, signal, socketserver, subprocess, sys, threading, time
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
    if KEYS == F_KEYS:
        return get(F_KEYS) or {}        # unreadable means nobody gets in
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


# files of a host, next to this one
def files(model=None):
    """Each model has its own. Without a name: those of a host started by version 0.5 or older."""
    global F_STATE, F_JOB, F_KEYS, F_STOP, F_LOG, F_PAST, F_SHARE
    F_STATE, F_JOB, F_KEYS, F_STOP, F_LOG, F_PAST, F_SHARE = (os.path.join(HERE, f"host-{model}." if model else "host-") + x
        for x in ("state.json", "job.json", "keys.json", "stop", "log", "history.jsonl", "share.json"))
    if not model:
        F_STATE, F_LOG = os.path.join(HERE, "host.json"), os.path.join(HERE, "host.log")


files()
EVERY = float(os.environ.get("LLM_FLEET_HISTORY_EVERY", "10"))      # seconds between two looks at what the model does


def put(path, obj):
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        json.dump(obj, f)
    for i in range(40):     # Windows refuses while someone else is reading the file
        try:
            return os.replace(path + ".tmp", path)
        except PermissionError:
            if i == 39:
                raise
            time.sleep(0.05)


def get(path):
    for _ in range(40):
        try:
            with open(path, encoding="utf-8") as f:
                return json.load(f)
        except PermissionError:
            time.sleep(0.05)
        except (FileNotFoundError, ValueError):
            return None
    return None


def work():
    """What the model's time goes to right now: reading, writing, idle or busy. None when the engine does not say.
    The same as work() in samples.js."""
    def ask(path):
        c = http.client.HTTPConnection("127.0.0.1", MODEL_PORT, timeout=4)
        try:
            c.request("GET", path)
            r = c.getresponse()
            text = r.read().decode("utf-8", "replace")
            if r.status != 200:
                return None
            try:
                return json.loads(text)
            except ValueError:
                return text
        finally:
            c.close()

    m = ask("/metrics")
    if isinstance(m, dict) and isinstance(m.get("live"), dict):
        live = m["live"]
        if live.get("state") in ("idle", "ready", None):
            return "idle"
        return "busy" if live.get("generated") is None else "writing" if live["generated"] else "reading"
    if isinstance(m, str) and re.search(r"^splash_", m, re.M):
        busy = re.search(r"^splash_frontend_active (\S+)$", m, re.M)
        return "busy" if busy and float(busy[1]) else "idle"
    slots = ask("/slots")
    if not isinstance(slots, list):
        return None
    on = [s for s in slots if s.get("is_processing")]
    if not on:
        return "idle"
    first = [s.get("next_token") for s in on]
    first = [(x[0] if x else None) if isinstance(x, list) else x for x in first]
    return "writing" if any((x or {}).get("n_decoded") for x in first) else "reading"


def record(ended):
    """Writes down once a minute how many seconds went to what, like history.js does on the computer that starts models.
    Nothing else is written there: no names and no prompts. It is kept, also after the model stops."""
    count, start, wait, idle = {}, time.time(), EVERY, 0

    def save():
        if count:
            try:
                with open(F_PAST, "a", encoding="utf-8") as f:
                    f.write(json.dumps({"t": round(start * 1000), **count}) + "\n")
            except OSError:
                pass            # a full disk must not stop the model
        count.clear()

    while not ended.wait(wait):
        passed = min(wait, 3 * EVERY)
        try:
            now = work()
            if now:
                count[now] = round(count.get(now, 0) + passed, 3)
            idle = idle + passed if now == "idle" else 0
            # engines may log every question, so ask less when little happens, and hardly at all when it does not say
            wait = min(2 * wait, 60 * EVERY) if not now else 3 * EVERY if idle >= 300 else EVERY
        except Exception:
            wait = EVERY        # still starting
        if time.time() - start >= 6 * EVERY:
            save()
            start = time.time()
    save()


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
    daemon_threads, slots = True, threading.BoundedSemaphore(64)
    # elsewhere a port that was just closed is refused for a while without this; on Windows it would let two programs share one
    allow_reuse_address = os.name != "nt"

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


def address(mode):
    """Foreground mode: Tailscale drops the address again when this process ends."""
    cmd = [TAILSCALE, "funnel" if mode == "--funnel" else "serve", str(PORT)]
    if not WINDOWS:     # the shell around it ends it when this process is gone, even after a crash
        cmd = ["/bin/sh", "-c", f'"$@" & t=$!; trap "kill $t; wait $t; exit 0" TERM; while kill -0 $t 2>/dev/null && kill -0 {os.getpid()} 2>/dev/null; do sleep 1; done; kill $t 2>/dev/null', "sh"] + cmd
    ts = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, **QUIET)
    if WINDOWS:
        die_with_me(ts)
    url = None
    try:
        dns = json.loads(subprocess.run([TAILSCALE, "status", "--json"], capture_output=True, timeout=15, **QUIET).stdout)["Self"]["DNSName"].rstrip(".")
        url = f"https://{dns}"
        print(f"gateway: address {url}/v1", flush=True)
    except Exception:
        pass
    return ts, url


WINDOWS = os.name == "nt"
QUIET = {"creationflags": 0x08000000} if WINDOWS else {}        # no console window


def die_with_me(process):
    """Windows: ends that process when this one is gone, even after a crash."""
    import ctypes
    from ctypes import wintypes
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateJobObjectW.restype = wintypes.HANDLE
    k.SetInformationJobObject.argtypes = (wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD)
    k.AssignProcessToJobObject.argtypes = (wintypes.HANDLE, wintypes.HANDLE)
    job, size = k.CreateJobObjectW(None, None), 144 if sys.maxsize > 2**32 else 112
    limits = ctypes.create_string_buffer(size)          # JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    limits[16:20] = (0x2000).to_bytes(4, "little")      # LimitFlags: kill everything in it when the last handle closes
    if not (job and k.SetInformationJobObject(job, 9, limits, size) and k.AssignProcessToJobObject(job, int(process._handle))):
        print(f"gateway: Tailscale may keep running after a crash (error {ctypes.get_last_error()})", flush=True)


def launch():
    job = json.loads(sys.stdin.readline())
    files(job["model"])
    old = get(F_STATE)
    if old and old["phase"] != "ended" and abs(time.time() - old["beat"]) < 20:
        sys.exit(f"{old['model']} is already running on that computer, started from somewhere else.")
    for old in (F_STOP, F_SHARE):
        if os.path.exists(old):
            os.remove(old)
    open(F_PAST, "a").close()       # being there tells attend() that this host counts
    put(F_KEYS, job.pop("keys"))
    put(F_JOB, job)
    put(F_STATE, {"id": job["id"], "model": job["model"], "phase": "starting", "beat": time.time()})
    # Windows ends everything a connection started when it closes, unless it is told to break away
    how = {"creationflags": 0x08000000 | 0x200 | 0x01000000} if WINDOWS else {"start_new_session": True}
    with open(F_LOG, "w", encoding="utf-8") as log:
        subprocess.Popen([sys.executable, "-u", os.path.abspath(__file__), "host", job["model"]], stdin=subprocess.DEVNULL, stdout=log, stderr=log, close_fds=True, **how)
    print("gateway: launched")


def host(model):
    """The engine runs inside the same script that a connected computer uses, and this process sends its signals. If this
    process dies, the signals end and the script stops the engine."""
    global PORT, MODEL_PORT, KEYS
    files(model)
    job = get(F_JOB)
    os.remove(F_JOB)
    KEYS, PORT, MODEL_PORT = F_KEYS, job["sharePort"], job["modelPort"]
    state, asked = {"id": job["id"], "model": job["model"], "phase": "starting"}, []
    for s in ("SIGTERM", "SIGINT"):
        signal.signal(getattr(signal, s), lambda *a: asked.append(1))
    if WINDOWS:
        import ctypes
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000001)      # do not go to sleep while sharing
    elif sys.platform == "darwin":
        subprocess.Popen(["caffeinate", "-i", "-w", str(os.getpid())], stdin=subprocess.DEVNULL)
    engine = subprocess.Popen(job["engine"], stdin=subprocess.PIPE, **QUIET)
    ts = srv = None
    over = threading.Event()
    past = threading.Thread(target=record, args=(over,), daemon=True)
    past.start()
    beat, end = [0], [time.monotonic() + job["timeout"], float("inf")]

    def say(line):
        try:
            engine.stdin.write(line)
            engine.stdin.flush()
        except OSError:
            pass

    def save(**k):
        state.update(k, beat=time.time(), left=round(min(end[0] - time.monotonic(), end[1] - time.time())) if end[1] < 1e18 else None)
        put(F_STATE, state)

    def why():
        """Keeps things going, and says why they should end."""
        if time.monotonic() - beat[0] >= 5:
            beat[0] = time.monotonic()
            say(b"beat\n")
            save()
        if asked or os.path.exists(F_STOP):
            return "stopped"
        if engine.poll() is not None:
            return "the model stopped by itself"
        if time.monotonic() >= end[0] or time.time() >= end[1]:     # the second also counts time spent asleep
            return "it took too long to start" if state["phase"] == "starting" else "time"

    def log():
        with open(F_LOG, encoding="utf-8", errors="replace") as f:
            return f.read()

    def ready():
        if "LLM_STARTED" not in log():      # an answer could come from another program
            return False
        try:
            c = http.client.HTTPConnection("127.0.0.1", MODEL_PORT, timeout=2)
            c.request("GET", "/health")
            if c.getresponse().status == 503:
                return False
            return bool(ask_model("/v1/models")["data"])
        except Exception:
            return False

    def down():
        nonlocal ts, srv
        if ts and ts.poll() is None:
            ts.terminate()
            ts.wait()
        if srv:
            srv.shutdown()
            srv.server_close()
        ts = srv = None

    def up(mode):
        nonlocal ts, srv
        if not TAILSCALE:
            raise OSError("Tailscale is not installed there")
        said = os.path.getsize(F_LOG)
        srv = Server(("127.0.0.1", PORT), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        ts, url = address(mode)
        return said, url, time.monotonic() + 180

    def since(said):
        with open(F_LOG, "rb") as f:
            f.seek(said)
            return f.read().decode("utf-8", "replace")

    reason = None
    try:
        while not reason and not ready():
            reason = why()
            time.sleep(0.5)
        end[0] = float("inf")
        if not reason:
            save(phase="running")
        want, said, url, limit, online, again, worked = {}, 0, None, 0, False, None, False
        while not reason:
            new = get(F_SHARE) or {}
            if new.get("n") != want.get("n"):       # told to go online, go offline, or end at another time
                if (new.get("mode") or "") != (want.get("mode") or "") or not online:
                    down()
                    online, worked, again = False, False, time.monotonic() if new.get("mode") else None
                end[:] = [time.monotonic() + new["seconds"], time.time() + new["seconds"]] if new.get("seconds") else [float("inf")] * 2
                want = new
                save(phase="online" if online else "running", n=want["n"], mode=want.get("mode"), url=url if online else None, error=None, done=online or not want.get("mode"))
            if again and time.monotonic() >= again:
                again = None
                try:
                    said, url, limit = up(want["mode"])
                except Exception as e:
                    down()
                    again = time.monotonic() + 15 if worked else None
                    save(error=None if worked else str(e), done=True)
            if ts:
                text = since(said) if not online else ""
                if not online and re.search(r"Available (on the internet|within)", text):
                    online = worked = True
                    save(phase="online", url=url, error=None, done=True)
                elif ts.poll() is not None or (not online and time.monotonic() > limit):
                    down()
                    if not worked:
                        save(error=text.strip()[-500:] or "Tailscale did not put it online", done=True)
                    else:       # Tailscale probably restarted, so try until it is back
                        online, again = False, time.monotonic() + 15
                        save(phase="running", url=None, done=True)
            reason = why()
            time.sleep(0.5)
    except Exception as e:
        reason = f"{type(e).__name__}: {e}"
    finally:
        print(f"gateway: going offline ({reason})", flush=True)
        over.set()
        past.join(10)
        down()
        say(b"stop\n")
        try:
            engine.stdin.close()
        except OSError:
            pass
        sure = True
        for _ in range(60):
            if engine.poll() is not None:
                break
            save()
            time.sleep(0.5)
        else:
            sure = False
            engine.kill()
        for old in (F_KEYS, F_SHARE):
            try:
                os.remove(old)
            except OSError:
                pass
        save(phase="ended", reason=reason, url=None, still=not sure or "LLM_STILL_RUNNING" in log())


def attend(want, model=None):
    files(model)
    heard, out, since = [time.monotonic()], threading.Lock(), []

    def tell(text):
        with out:
            sys.stdout.buffer.write((text + "\n").encode("utf-8", "replace"))
            sys.stdout.buffer.flush()

    def listen():
        for line in sys.stdin:
            heard[0] = time.monotonic()
            if line.startswith("keys "):
                try:
                    new = json.loads(line[5:])
                    put(F_KEYS, {str(n): {"sha256": str(v["sha256"])} for n, v in new["keys"].items()})
                    tell(f"gateway: using key list {new['id']}")
                except Exception as e:
                    tell(f"gateway: could not use the key list ({type(e).__name__})")
            elif line.startswith("share "):
                put(F_SHARE, json.loads(line[6:]))
            elif line.startswith("history "):       # the last time it already has
                since[:] = [float(line[8:])]
            elif line.strip() == "stop":
                open(F_STOP, "w").close()
        os._exit(0)

    place = [-1]        # how far that file has been read

    def history():
        """Sends what was recorded after the time asked for. The first answer comes even when there is nothing yet."""
        try:
            if not since or os.path.getsize(F_PAST) == place[0]:
                return
            new, first = [], place[0] < 0
            with open(F_PAST, "rb") as f:
                f.seek(max(0, place[0]))
                text = f.read()
                text = text[:text.rfind(b"\n") + 1]        # a line may still be half written
                place[0] = max(0, place[0]) + len(text)
                for line in text.splitlines():
                    try:
                        x = json.loads(line)
                    except ValueError:
                        continue
                    if x["t"] > since[0]:
                        new.append(x)
        except OSError:
            return
        for i in range(0, len(new) or first, 200):
            tell("gateway: history " + json.dumps(new[i:i + 200]))
        if new:
            since[0] = new[-1]["t"]

    first = get(F_STATE)
    if not first or first["id"] != want:
        return tell('gateway: state {"phase": "ended", "reason": "it is no longer running"}')
    threading.Thread(target=listen, daemon=True).start()
    pos, seen, last, changed = max(0, os.path.getsize(F_LOG) - 20000), None, None, time.monotonic()
    while time.monotonic() - heard[0] < 90:
        s = get(F_STATE) or {}
        if s.get("id") != want:
            return tell('gateway: state {"phase": "ended", "reason": "it is no longer running"}')
        with open(F_LOG, "rb") as f:
            f.seek(pos)
            new = f.read()
        new = new[:new.rfind(b"\n") + 1]
        if new:
            pos += len(new)
            tell(new.decode("utf-8", "replace").rstrip("\n"))
        if s["beat"] != last:
            last, changed = s["beat"], time.monotonic()
        if s["phase"] != "ended" and time.monotonic() - changed > 30:
            s.update(phase="ended", reason="it ended unexpectedly, for example because that computer restarted")
        if s["phase"] == "ended":       # the other side leaves when it hears this, so the history goes first
            for _ in range(20):
                if since:
                    break
                time.sleep(0.1)
        history()
        facts = {k: s.get(k) for k in ("phase", "url", "reason", "still", "n", "mode", "error", "done")}
        if facts != seen:
            seen = facts
            tell("gateway: state " + json.dumps({**facts, "left": s.get("left")}))
        if s["phase"] == "ended":
            return
        time.sleep(0.5)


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
    ts = address(mode)[0] if mode else None
    try:
        while time.time() - beat[0] < 90 and (ts is None or ts.poll() is None):
            time.sleep(1)
        print("gateway: going offline", flush=True)
    finally:
        if ts and ts.poll() is None:
            ts.terminate()
            ts.wait()


def main():
    a = sys.argv[1:]
    cmd = a[0] if a else ""
    if cmd == "serve":
        return serve(a[1:])
    if cmd == "launch":
        return launch()
    if cmd == "host" and len(a) == 2:
        return host(a[1])
    if cmd == "attend" and len(a) in (2, 3):
        return attend(*a[1:])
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
