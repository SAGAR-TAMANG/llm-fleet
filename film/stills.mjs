// Writes docs/img/home.svg (Figure 1 without JavaScript) and docs/img/og.html, the page behind the link preview image.
import fs from 'node:fs'
import { frame } from '../docs/figure.js'
const docs = new URL('../docs/', import.meta.url), css = fs.readFileSync(new URL('figure.css', docs), 'utf8')
const light = '--paper:#fff;--ink:#111;--shade:#f1f1ef;--rule:#e2e2df;--signal:#d92b1c'
fs.writeFileSync(new URL('img/home.svg', docs), `<svg xmlns="http://www.w3.org/2000/svg" class="fig" viewBox="-34.5 -14 140 74"><style>svg{${light};background:#fff}${css}</style>${frame(19.9, { size: 2.6 })}</svg>\n`)
if (process.argv[2]) fs.writeFileSync(process.argv[2], `<!doctype html><base href="${docs}"><link rel="stylesheet" href="fonts/fonts.css"><style>:root{${light}}${css}
body{margin:0;width:1200px;height:630px;overflow:hidden;background:#fff;color:#111;font:400 68px/1.04 "STIX Two Text";letter-spacing:-.02em}
h1{position:absolute;left:600px;top:52px;margin:0;font:inherit}svg{position:absolute;left:-10px;top:10px;--hair:1.5px!important}p{position:absolute;left:60px;bottom:44px;margin:0;font-size:32px;letter-spacing:0}</style>
<svg class="fig" width="1200" height="660" viewBox="-36 -24 140 77">${frame(19.9, { labels: false })}</svg><h1>Your graphics card<br>is in the other room.</h1><p>llm-fleet</p>`)
