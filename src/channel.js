// Builds the process that runs a command on a computer and stops it, wherever that computer is.
//
// The command is wrapped in a small script that reads lines from standard input. The supervisor sends one every few
// seconds. If they stop coming (Ctrl+C, crash, lost connection, sleep), the script ends the command by itself.
import { spawn, spawnSync } from 'node:child_process'
import { fail } from './config.js'

const SSH = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15']
export const sq = s => `'${String(s).replace(/'/g, `'\\''`)}'`          // quoting for sh
const psq = s => `'${String(s).replace(/'/g, "''")}'`                    // quoting for PowerShell
export const powershell = script =>
  `powershell -NoProfile -NonInteractive -OutputFormat Text -EncodedCommand ${Buffer.from("$ProgressPreference='SilentlyContinue'\n" + script, 'utf16le').toString('base64')}`

export function unixScript({ command, port, cwd, env = {}, background, stop }) {
  return [
    port ? `if command -v nc >/dev/null 2>&1 && nc -z 127.0.0.1 ${port} >/dev/null 2>&1; then echo "LLM_PORT_BUSY"; exit 3; fi` : '',
    'echo LLM_STARTED',
    cwd ? `cd ${sq(cwd)} || exit 1` : '',
    ...Object.entries(env).map(([k, v]) => `export ${k}=${sq(v)}`),
    'set -m',                                        // gives the command its own process group
    `( ${command}\n) </dev/null & p=$!`,
    'set +m',
    background ? '' : '( while kill -0 $p 2>/dev/null; do sleep 1; done; kill -TERM $$ 2>/dev/null ) & w=$!',
    `end() { trap '' TERM; ${background ? '' : 'kill $w 2>/dev/null;'} ${stop ? `( ${stop}\n) </dev/null;` : ''} kill -TERM -- -$p 2>/dev/null; for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do kill -0 -- -$p 2>/dev/null || break; sleep 0.5; done; kill -KILL -- -$p 2>/dev/null;${port ? ` sleep 0.2; if command -v nc >/dev/null 2>&1 && nc -z 127.0.0.1 ${port} >/dev/null 2>&1; then echo LLM_STILL_RUNNING; fi;` : ''} exit 0; }`,
    'trap end TERM HUP INT',
    'while read -r line; do [ "$line" = stop ] && break; done',
    'end',
  ].filter(Boolean).join('\n')
}

export function windowsScript({ command, port, cwd, env = {}, background, stop }) {
  // Start-Process passes quotes inside a command on unchanged, which "& cmd.exe" does not. <nul gives the command its
  // own empty input, so an engine that reads input cannot swallow the lines meant for this script.
  const cmd = c => `Start-Process cmd.exe -ArgumentList ${psq(`/d /s /c "(${c}) <nul"`)} -NoNewWindow -PassThru`
  const cleanup = [
    stop ? `$s = ${cmd(stop)}; $null = $s.Handle; $null = $s.WaitForExit(15000)` : '',
    'if (-not $p.HasExited) { & taskkill.exe /T /F /PID $p.Id 2>&1 | Out-Null }',
    port ? `foreach ($i in 1..20) { $busy = Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue; if (-not $busy) { break }; Start-Sleep -Milliseconds 250 }; if ($busy) { [Console]::WriteLine('LLM_STILL_RUNNING') }` : '',
  ].filter(Boolean).join('\n')
  return [
    port ? `if (Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue) { 'LLM_PORT_BUSY'; exit 3 }` : '',
    "'LLM_STARTED'",
    cwd ? `Set-Location -LiteralPath ${psq(cwd)}` : '',
    ...Object.entries(env).map(([k, v]) => `$env:${k}=${psq(v)}`),
    `$p = ${cmd(command)}`,
    '$null = $p.Handle',
    // A second thread ends everything after 90 seconds of silence, because the loop below only moves when a line arrives.
    '$h = [hashtable]::Synchronized(@{ last = Get-Date; done = $false })',
    '$rs = [runspacefactory]::CreateRunspace(); $rs.Open()',
    "$rs.SessionStateProxy.SetVariable('h', $h); $rs.SessionStateProxy.SetVariable('p', $p)",
    '$watch = [powershell]::Create(); $watch.Runspace = $rs',
    `$null = $watch.AddScript(${psq(`while (((Get-Date) - $h.last).TotalSeconds -lt 90) { Start-Sleep 1; if ($h.done) { return } }\n${cleanup}\n[Environment]::Exit(0)`)})`,
    '$null = $watch.BeginInvoke()',
    // Lines must be read through $input: PowerShell takes standard input for itself, so reading it directly loses them.
    `foreach ($line in $input) { $h.last = Get-Date; if ($line -eq 'stop'${background ? '' : ' -or $p.HasExited'}) { break } }`,
    '$h.done = $true',
    cleanup,
    '[Environment]::Exit(0)',
  ].filter(Boolean).join('\n')
}

const isWin = c => c.os === 'windows'
/** The same wrapped command, for a program on that computer to start. */
export const wrapped = (computer, spec) => isWin(computer) ? powershell(windowsScript(spec)) : ['bash', '-c', unixScript(spec)]
/** Starts a server command on a computer. Its output goes to `log` (a file descriptor). */
export function openServer(computer, spec, localPort, log) {
  const stdio = ['pipe', log, log]
  if (!computer.ssh) return spawn('bash', ['-c', unixScript(spec)], { stdio, detached: true })
  const remote = isWin(computer) ? powershell(windowsScript(spec)) : `bash -c ${sq(unixScript(spec))}`
  return spawn('ssh', [...SSH, '-o', 'ExitOnForwardFailure=yes', '-L', `127.0.0.1:${localPort}:127.0.0.1:${spec.port}`, '--', computer.ssh, remote], { stdio, detached: true })
}

const shellWord = (c, s) => isWin(c) ? (/\s/.test(s) ? `"${s}"` : s) : sq(s)
/** A plain program with arguments, for the key checker. */
export function argv(computer, words, extra = []) {
  return computer.ssh ? ['ssh', [...SSH, ...extra, '--', computer.ssh, words.map(w => shellWord(computer, w)).join(' ')]] : [words[0], words.slice(1)]
}
/** Runs a short script and returns what it printed. */
export function run(computer, { unix, windows }) {
  const r = !computer.ssh ? spawnSync('bash', ['-c', unix], { encoding: 'utf8', timeout: 40000 })
    : spawnSync('ssh', [...SSH, '--', computer.ssh, isWin(computer) ? powershell(windows) : `bash -c ${sq(unix)}`], { encoding: 'utf8', timeout: 40000, input: '' })
  return { ok: r.status === 0, out: (r.stdout || '').replace(/\r/g, '').trim(), err: (r.stderr || '').trim() }
}
/** Words that print the last lines of a file, then whatever was added each time a line arrives on standard input. */
export function reader(computer, file, lines) {
  const unix = `f=${sq(file)}; n=-1
while read -r _; do
  s=$(wc -c < "$f" 2>/dev/null | tr -d ' ') || s=0; s=\${s:-0}
  if [ $n -lt 0 ]; then [ $s -gt 0 ] && head -c $s "$f" | tail -n ${lines}
  else [ $s -lt $n ] && n=0; [ $s -gt $n ] && tail -c +$((n + 1)) "$f" | head -c $((s - n)); fi
  n=$s
done; exit 0`
  // opened so that the key checker can go on writing to it
  const windows = `$f = ${psq(file)}; $n = -1; $out = [Console]::OpenStandardOutput()
foreach ($line in $input) {
  if (-not (Test-Path -LiteralPath $f)) { $n = 0; continue }
  $s = New-Object IO.FileStream((Resolve-Path -LiteralPath $f).ProviderPath, 'Open', 'Read', 'ReadWrite,Delete')
  try {
    $first = $n -lt 0
    if ($first) { $n = [Math]::Max(0, $s.Length - 65536) } elseif ($s.Length -lt $n) { $n = 0 }
    $null = $s.Seek($n, 'Begin'); $b = New-Object byte[] ($s.Length - $n); $got = $s.Read($b, 0, $b.Length); $n += $got
  } finally { $s.Dispose() }
  if ($first) { $t = [Text.Encoding]::UTF8.GetString($b, 0, $got).TrimEnd() -split "\`n"; $b = [Text.Encoding]::UTF8.GetBytes((($t | Select-Object -Last ${lines}) -join "\`n") + "\`n"); $got = $b.Length }
  $out.Write($b, 0, $got); $out.Flush()
}
[Environment]::Exit(0)`
  if (!computer.ssh) return ['bash', ['-c', unix]]
  return ['ssh', [...SSH, '--', computer.ssh, isWin(computer) ? powershell(windows) : `bash -c ${sq(unix)}`]]
}
/** Works out which system an SSH computer runs. */
export function detectOs(ssh) {
  const go = cmd => spawnSync('ssh', [...SSH, '--', ssh, cmd], { encoding: 'utf8', timeout: 30000, input: '' })
  const a = go('uname -s')
  if (a.status === 255) fail(`Could not connect to ${ssh} over SSH without a password:\n${(a.stderr || '').trim()}`)
  const u = (a.stdout || '').trim()
  if (u === 'Linux') return 'linux'
  if (u === 'Darwin') return 'mac'
  if (/windows/i.test(go(powershell('$env:OS')).stdout || '')) return 'windows'
  fail(`Connected to ${ssh}, but could not tell whether it runs Windows, macOS or Linux.`)
}
export function copyTo(computer, from, to) {
  const r = spawnSync('scp', ['-q', '-o', 'BatchMode=yes', '--', from, `${computer.ssh}:${to.replace(/\\/g, '/')}`], { encoding: 'utf8', timeout: 40000 })
  if (r.status !== 0) fail(`Could not copy the key checker to the other computer: ${(r.stderr || '').trim()}`)
}
