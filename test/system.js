// What differs between Windows and the other systems in the tests.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
export const WINDOWS = process.platform === 'win32'
export const python = WINDOWS ? 'python' : 'python3'
const here = path.dirname(fileURLToPath(import.meta.url)), q = s => WINDOWS ? `"${s}"` : `'${s}'`
/** A command line, as in the settings, that runs one of the helper programs in this folder. */
export const command = (file, ...words) => `${WINDOWS ? '' : 'exec '}${q(process.execPath)} ${q(path.join(here, file))} ${words.join(' ')}`.trim()
export const quoted = q
