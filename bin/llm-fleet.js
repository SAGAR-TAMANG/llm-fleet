#!/usr/bin/env node
import { main } from '../src/cli.js'
const args = process.argv.slice(2), end = args.indexOf('--'), json = (end < 0 ? args : args.slice(0, end)).includes('--json')
main(args).catch(e => {
  if (json) console.log(JSON.stringify({ ok: false, error: e.message }))
  console.error(e.expected ? e.message : e)
  process.exit(1)
})
