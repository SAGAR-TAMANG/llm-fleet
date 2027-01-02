// An engine that goes on in the background. Usage: detach.js start PORT PIDFILE, or detach.js stop PIDFILE
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const [what, a, b] = process.argv.slice(2)
if (what === 'stop') process.kill(Number(fs.readFileSync(a)))
else {
  const c = spawn(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-server.js'), a, 'bg'], { detached: true, stdio: 'ignore', windowsHide: true })
  c.unref(); fs.writeFileSync(b, String(c.pid))
}
