// Stands in for a model server. Usage: fake-server.js PORT NAME [slow|crash]
import http from 'node:http'
const [port, name, mode] = process.argv.slice(2), t0 = Date.now()
if (mode === 'crash') { console.log('cannot load model'); process.exit(2) }
http.createServer((q, r) => {
  const ready = mode !== 'slow' || Date.now() - t0 > 1500
  const send = (s, o) => { r.writeHead(s, { 'content-type': 'application/json' }); r.end(JSON.stringify(o)) }
  if (!ready) return send(503, {})
  if (q.url === '/v1/models') return send(200, { data: [{ id: name }] })
  if (q.url === '/props') return send(200, { default_generation_settings: { n_ctx: 4096 } })
  if (q.url === '/health') return send(200, {})
  let body = ''
  q.on('data', d => { body += d }).on('end', () => {
    const { model = name } = JSON.parse(body || '{}')       // strict about names, as some engines are
    send(model === name ? 200 : 404, { model, choices: [{ message: { content: 'hi' } }] })
  })
}).listen(Number(port), '127.0.0.1')
