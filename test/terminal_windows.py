"""terminal.py for Windows, used in the same way. Needs: pip install pywinpty pyte
The Windows terminal sends only what changed on the screen, so this keeps the whole screen and looks for the text there.
Prints each different screen that was shown."""
import json, queue, re, subprocess, sys, threading, time
import pyte
from winpty import PtyProcess
sys.stdout.reconfigure(encoding='utf8')
steps, command = json.loads(sys.argv[1]), sys.argv[2:]
p = PtyProcess.spawn(subprocess.list2cmdline(command), dimensions=(30, 110))
screen, got, shown, last = pyte.Screen(110, 30), queue.Queue(), [], time.time()
stream = pyte.Stream(screen)
def read():
    while True:
        try: got.put(p.read(65536))
        except EOFError: return got.put(None)
threading.Thread(target=read, daemon=True).start()
def look(wait):
    """Takes in what was written. False when the program has ended."""
    global last
    try: d = got.get(timeout=wait)
    except queue.Empty: return True
    if d is None: return False
    stream.feed(d); last = time.time()
    now = '\n'.join(l.rstrip() for l in screen.display).strip('\n')
    if not shown or shown[-1] != now: shown.append(now)
    return True
def leave(code, why=''):
    print('\n----\n'.join(shown)); why and print(why); sys.stdout.flush()
    if p.isalive(): p.terminate(force=True)
    import os; os._exit(code)
mark = 0
for text, typed in steps:
    end, find = time.time() + 30, re.compile('.*?'.join(map(re.escape, text.split('>>'))), re.S)
    # only screens drawn after the last key count
    while not (any(find.search(s) for s in shown[mark:]) and find.search(shown[-1])):
        if not look(.1) or time.time() > end: leave(1, f'NEVER SHOWN: {text}')
    while time.time() - last < .25 and look(.05): pass
    mark = len(shown)
    if typed: p.write(typed)
end = time.time() + 30
while time.time() < end and look(.1): pass
if p.isalive(): time.sleep(1)
if p.isalive(): leave(1, 'STILL OPEN')
leave(p.exitstatus or 0)
