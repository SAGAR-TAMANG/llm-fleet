// Runs every test, the same way on every system.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const here = path.dirname(fileURLToPath(import.meta.url)), files = fs.readdirSync(here).filter(f => f.endsWith('.test.js')).map(f => path.join(here, f))
process.exit(spawnSync(process.execPath, ['--test', '--test-reporter=spec', ...files], { stdio: 'inherit', env: { ...process.env, NO_UPDATE_NOTIFIER: '1' } }).status ?? 1)
