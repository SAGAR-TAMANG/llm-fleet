// Builds the process that runs a command on a computer and stops it, wherever that computer is.
//
// The command is wrapped in a small script that reads lines from standard input. The supervisor sends one every few
// seconds. If they stop coming (Ctrl+C, crash, lost connection, sleep), the script ends the command by itself.
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fail } from './config.js'

const SSH = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15']
export const sq = s => `'${String(s).replace(/'/g, `'\\''`)}'`          // quoting for sh
export const psq = s => `'${String(s).replace(/'/g, "''")}'`                    // quoting for PowerShell
const psArgs = script => ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from("$ProgressPreference='SilentlyContinue'\n" + script, 'utf16le').toString('base64')]
export const powershell = script => `powershell ${psArgs(script).join(' ')}`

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

const WINDOWS = process.platform === 'win32'
export const isWin = c => c.ssh ? c.os === 'windows' : WINDOWS
/** What to start for a program installed here. On Windows many are .cmd files, which only cmd.exe can run. */
export function program(name, args) {
  if (!WINDOWS) return [name, args, {}]
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean).map(d => d.replace(/^"(.*)"$/, '$1'))
  const file = dirs.flatMap(d => [path.join(d, `${name}.exe`), path.join(d, `${name}.cmd`)]).find(f => fs.existsSync(f))
  if (!file || file.endsWith('.exe')) return [file || name, args, {}]
  const caret = s => s.replace(/[()\][%!^"`<>&|;, *?]/g, '^$&')
  // quoted for the program itself, then twice for cmd.exe: it reads the line once here and once inside the .cmd file
  const word = a => caret(caret(`"${String(a).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`))
  return ['cmd.exe', ['/d', '/s', '/c', `"${[caret(file), ...args.map(word)].join(' ')}"`], { windowsVerbatimArguments: true }]
}
/** What to start for a command line written by the user. */
export const shell = line => WINDOWS ? ['cmd.exe', ['/d', '/s', '/c', `"${line}"`], { windowsVerbatimArguments: true }] : ['/bin/sh', ['-c', line], {}]
/** The same wrapped command, for a program on that computer to start. */
export const wrapped = (computer, spec) => isWin(computer) ? powershell(windowsScript(spec)) : ['bash', '-c', unixScript(spec)]
/** Starts a server command on a computer. Its output goes to `log` (a file descriptor). */
export function openServer(computer, spec, localPort, log) {
  const stdio = ['pipe', log, log]
  // On Windows a program started from here dies with this one, before it could clean up, but what that program starts
  // does not. So cmd.exe stands in between, and the script sees its input end and stops the command.
  if (!computer.ssh && WINDOWS) return spawn('cmd.exe', ['/d', '/s', '/c', `"${powershell(windowsScript(spec))}"`], { stdio, windowsHide: true, windowsVerbatimArguments: true })
  if (!computer.ssh) return spawn('bash', ['-c', unixScript(spec)], { stdio, detached: true })
  const remote = isWin(computer) ? powershell(windowsScript(spec)) : `bash -c ${sq(unixScript(spec))}`
  return spawn('ssh', [...SSH, '-o', 'ExitOnForwardFailure=yes', '-L', `127.0.0.1:${localPort}:127.0.0.1:${spec.port}`, '--', computer.ssh, remote], { stdio, detached: !WINDOWS, windowsHide: true })
}

const shellWord = (c, s) => isWin(c) ? (/\s/.test(s) ? `"${s}"` : s) : sq(s)
/** A plain program with arguments, for the key checker. */
export function argv(computer, words, extra = []) {
  return computer.ssh ? ['ssh', [...SSH, ...extra, '--', computer.ssh, words.map(w => shellWord(computer, w)).join(' ')]] : [words[0], words.slice(1)]
}
/** Runs a short script and returns what it printed. */
export function run(computer, { unix, windows }) {
  const r = spawnSync(...script(computer, unix, windows), { encoding: 'utf8', timeout: 40000, input: '', windowsHide: true })
  return { ok: r.status === 0, out: (r.stdout || '').replace(/\r/g, '').trim(), err: (r.stderr || '').trim() }
}
/** The same without waiting, so that a screen stays alive meanwhile. */
export const runLater = (computer, { unix, windows }) => new Promise(ok => {
  const [file, args] = script(computer, unix, windows), p = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 60000 }), out = [], err = []
  p.stdout.on('data', d => out.push(d)); p.stderr.on('data', d => err.push(d))
  p.on('error', e => ok({ ok: false, out: '', err: e.message }))
  p.on('close', code => ok({ ok: code === 0, out: Buffer.concat(out).toString().replace(/\r/g, '').trim(), err: Buffer.concat(err).toString().trim() }))
})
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
    if ($first) { $n = [Math]::Max(0, $s.Length - ${Math.max(65536, lines * 200)}) } elseif ($s.Length -lt $n) { $n = 0 }
    $null = $s.Seek($n, 'Begin'); $b = New-Object byte[] ($s.Length - $n); $got = $s.Read($b, 0, $b.Length); $n += $got
  } finally { $s.Dispose() }
  if ($first) { $t = [Text.Encoding]::UTF8.GetString($b, 0, $got).TrimEnd() -split "\`n"; $b = [Text.Encoding]::UTF8.GetBytes((($t | Select-Object -Last ${lines}) -join "\`n") + "\`n"); $got = $b.Length }
  $out.Write($b, 0, $got); $out.Flush()
}
[Environment]::Exit(0)`
  return script(computer, unix, windows)
}
const script = (c, unix, windows) => c.ssh ? ['ssh', [...SSH, '--', c.ssh, isWin(c) ? powershell(windows) : `bash -c ${sq(unix)}`]] : isWin(c) ? ['powershell', psArgs(windows)] : ['bash', ['-c', unix]]
/** Words that print one line about the computer each time a line arrives on standard input. See machine() in samples.js. */
export function gauge(computer) {
  const ask = 'nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw --format=csv,noheader,nounits'
  const unix = `a=0; b=0; cpu() { read -r _ u n s i w q f t _ < /proc/stat; x=$((u+n+s+q+f+t)); y=$((x+i+w)); }
while read -r _; do
  o=; if [ -r /proc/stat ]; then
    [ $b -eq 0 ] && { cpu; a=$x; b=$y; sleep 0.3; }          # busy since the last look, so the first time look twice
    cpu; [ $y -gt $b ] && o="cpu=$((100*(x-a)/(y-b)))"; a=$x; b=$y
    o="$o|mem=$(awk '/^MemTotal/{t=$2} /^MemAvailable/{v=$2} END{printf "%.0f,%.0f",(t-v)*1024,t*1024}' /proc/meminfo)"
  else
    c=$(sysctl -n hw.ncpu); m=$(sysctl -n hw.memsize); v=$(memory_pressure -Q | sed -n 's/.*percentage: *\\([0-9]*\\)%.*/\\1/p')
    o="cpu=$(LC_ALL=C ps -A -o %cpu= | awk -v c=$c '{s+=$1} END{s/=c; printf "%.0f",(s>100?100:s)}')|mem=$((m/100*(100-\${v:-0}))),$m"
    g=$(ioreg -r -d 1 -c IOAccelerator | sed -n 's/.*"Device Utilization %"=\\([0-9]*\\).*/\\1/p' | head -1)
    [ -n "$g" ] && o="$o|gpu=$(sysctl -n machdep.cpu.brand_string),$g"
  fi
  if command -v nvidia-smi >/dev/null 2>&1; then while read -r l; do [ -n "$l" ] && o="$o|gpu=$l"; done <<< "$(${ask} 2>/dev/null)"; fi
  echo "$o"
done; exit 0`
  const windows = `$c = $null; try { $c = New-Object Diagnostics.PerformanceCounter('Processor', '% Processor Time', '_Total'); [void]$c.NextValue() } catch {}
foreach ($line in $input) {
  $o = Get-CimInstance Win32_OperatingSystem; $t = [int64]$o.TotalVisibleMemorySize * 1024; $p = @("mem=$($t - [int64]$o.FreePhysicalMemory * 1024),$t")
  try { $p += "cpu=$([math]::Round($c.NextValue()))" } catch {}
  try { foreach ($g in @(${ask} 2>$null)) { if ($g) { $p += "gpu=$g" } } } catch {}
  [Console]::Out.WriteLine($p -join '|'); [Console]::Out.Flush()
}
[Environment]::Exit(0)`
  return script(computer, unix, windows)
}
/** Works out which system an SSH computer runs. */
export function detectOs(ssh) {
  const go = cmd => spawnSync('ssh', [...SSH, '--', ssh, cmd], { encoding: 'utf8', timeout: 30000, input: '', windowsHide: true })
  const a = go('uname -s')
  if (a.status === 255) fail(`Could not connect to ${ssh} over SSH without a password:\n${(a.stderr || '').trim()}`)
  const u = (a.stdout || '').trim()
  if (u === 'Linux') return 'linux'
  if (u === 'Darwin') return 'mac'
  if (/windows/i.test(go(powershell('$env:OS')).stdout || '')) return 'windows'
  fail(`Connected to ${ssh}, but could not tell whether it runs Windows, macOS or Linux.`)
}
export function copyTo(computer, from, to) {
  const r = spawnSync('scp', ['-q', '-o', 'BatchMode=yes', '--', from, `${computer.ssh}:${to.replace(/\\/g, '/')}`], { encoding: 'utf8', timeout: 40000, windowsHide: true })
  if (r.status !== 0) fail(`Could not copy the key checker to the other computer: ${(r.stderr || '').trim()}`)
}
