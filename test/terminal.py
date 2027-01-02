"""Runs a command in a real terminal and types into it. usage: terminal.py '[["text to wait for", "keys"], ...]' COMMAND...
Prints everything that was shown, without colours. Fails if a text does not appear in 20 seconds.
"A>>B" waits for A and then B after it: what a program said, and then the hint that shows it takes keys again."""
import fcntl, json, os, pty, re, select, struct, sys, termios, time
steps, command = json.loads(sys.argv[1]), sys.argv[2:]
pid, fd = pty.fork()
if pid == 0:
    os.environ['TERM'] = 'xterm-256color'
    os.execvp(command[0], command)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 30, 110, 0, 0))
plain = lambda b: re.sub(r'\x1b\[[0-9;?]*[ -/]*[@-~]', '', b.decode('utf8', 'ignore')).replace('\r', '')
everything, seen, code = b'', b'', None
def more(wait):
    global everything, seen
    if select.select([fd], [], [], wait)[0]:
        try: d = os.read(fd, 65536)
        except OSError: return False
        everything += d; seen += d
        return bool(d)
    return True
for text, typed in steps:
    end = time.time() + 20
    while not re.search('.*?'.join(map(re.escape, text.split('>>'))), plain(seen), re.S):
        if not more(.1) or time.time() > end:
            print(plain(everything)); print(f'NEVER SHOWN: {text}'); os.kill(pid, 9); sys.exit(1)
    time.sleep(.15)
    while select.select([fd], [], [], 0)[0] and more(0): pass          # all of it: a Mac hands over 1 KB at a time
    seen = b''
    if typed: os.write(fd, typed.encode())          # it may have ended already
end = time.time() + 20
while more(.1) and time.time() < end: pass
print(plain(everything))
done, status = os.waitpid(pid, os.WNOHANG)
if not done:
    time.sleep(.5); done, status = os.waitpid(pid, os.WNOHANG)
if not done: os.kill(pid, 9); print('STILL OPEN'); sys.exit(1)
sys.exit(os.waitstatus_to_exitcode(status))
