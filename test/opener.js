// A model's own way to be opened: says which model, and writes the line typed to a file. Usage: opener.js FILE
import fs from 'node:fs'
import readline from 'node:readline'
process.stdout.write(`opened ${process.env.LLM_FLEET_MODEL} `)
readline.createInterface({ input: process.stdin }).once('line', l => { fs.writeFileSync(process.argv[2], `${l}\n`); process.exit(0) })
