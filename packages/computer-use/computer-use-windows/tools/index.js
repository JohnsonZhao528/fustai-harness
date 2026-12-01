/**
 * Model-facing Windows desktop control tools for the FustAI Harness "computer" agent preset.
 *
 * The heavy lifting lives in `scripts/desktop.ps1`, a Windows PowerShell 5.1 helper that wraps
 * Win32 window enumeration, UI Automation, GDI screen capture and SendInput. This module keeps a
 * long-lived engine process ("daemon") and turns tool arguments into base64 JSON request lines,
 * then turns its JSON reply into model-facing text.
 *
 * Transports:
 * - daemon: one `powershell.exe -File desktop.ps1 -Serve` per Node process, reused across calls
 *   (no ~1 s PowerShell start + Add-Type compile per call). Requests are serialized through a
 *   queue; a request timeout kills the daemon and the next call respawns it.
 * - one-shot: the v1 contract (`-RequestFile` / `-ResponseFile`), used as the fallback when the
 *   daemon cannot start or keeps breaking, and in tests.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const inject = ['tools']

const SCRIPT = fileURLToPath(new URL('../scripts/desktop.ps1', import.meta.url))
const SHELL = 'powershell.exe'
const REQUEST_TIMEOUT_MS = 120000
const STARTUP_TIMEOUT_MS = 10000
const IDLE_TIMEOUT_MS = 10 * 60 * 1000
const MAX_DAEMON_BREAKS = 2
const MAX_UI_NODES = 400
const PS_FLAGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File']

const INPUT_KINDS = ['click', 'type', 'key', 'scroll', 'drag']
const OBSERVE_MODES = ['none', 'screenshot', 'ui', 'both']
const SCREENSHOT_FORMATS = ['png', 'jpeg']

function stateDirectory() {
  const dir = join(tmpdir(), 'dsh-computer')
  mkdirSync(dir, { recursive: true })
  return dir
}

function sessionKey(exec) {
  const id = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : 'anonymous'
  return id.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 96) || 'anonymous'
}

function text(value) {
  return [{ type: 'text', text: value }]
}

/** Error carrying a transport-level code so the request loop can classify a daemon failure. */
function engineError(message, engineCode) {
  const error = new Error(message)
  if (engineCode) error.engineCode = engineCode
  return error
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Keep one entry per live engine client and kill every daemon when the Node process exits.
 * Registered lazily so importing this module never touches process state on its own.
 */
const activeShutdowns = new Set()
let exitHookInstalled = false

function trackShutdown(shutdown) {
  activeShutdowns.add(shutdown)
  if (!exitHookInstalled) {
    exitHookInstalled = true
    process.once('exit', () => {
      for (const dispose of [...activeShutdowns]) {
        try { dispose() } catch {}
      }
    })
  }
  return () => { activeShutdowns.delete(shutdown) }
}

/**
 * Create one transport client owning at most one daemon process.
 *
 * Production uses every default; tests inject `command`, `script`, `daemonArgs`, `oneShotArgs`,
 * `dir`, `env`, and the timeouts so the whole protocol can be exercised without the real engine.
 *
 * @param {object} [options] - transport overrides.
 * @returns {{ request: Function, shutdown: Function, stats: Function }} client.
 */
export function createEngineClient(options = {}) {
  const config = {
    command: typeof options.command === 'string' ? options.command : SHELL,
    script: typeof options.script === 'string' ? options.script : SCRIPT,
    spawn: typeof options.spawn === 'function' ? options.spawn : spawn,
    env: options.env && typeof options.env === 'object' ? options.env : undefined,
    dir: typeof options.dir === 'function' ? options.dir : stateDirectory,
    daemonArgs: typeof options.daemonArgs === 'function'
      ? options.daemonArgs
      : (script) => [...PS_FLAGS, script, '-Serve'],
    oneShotArgs: typeof options.oneShotArgs === 'function'
      ? options.oneShotArgs
      : (script, requestFile, responseFile) => [...PS_FLAGS, script, '-RequestFile', requestFile, '-ResponseFile', responseFile],
    startupTimeoutMs: Number.isFinite(options.startupTimeoutMs) ? options.startupTimeoutMs : STARTUP_TIMEOUT_MS,
    requestTimeoutMs: Number.isFinite(options.requestTimeoutMs) ? options.requestTimeoutMs : REQUEST_TIMEOUT_MS,
    idleTimeoutMs: Number.isFinite(options.idleTimeoutMs) ? options.idleTimeoutMs : IDLE_TIMEOUT_MS,
    maxDaemonBreaks: Number.isFinite(options.maxDaemonBreaks) ? options.maxDaemonBreaks : MAX_DAEMON_BREAKS,
    useDaemon: options.useDaemon !== false,
  }

  /** @type {null | object} the ready daemon handle, if any. */
  let current = null
  /** @type {null | Promise<object>} an in-flight daemon start. */
  let starting = null
  /** @type {null | NodeJS.Timeout} idle-kill timer. */
  let idleTimer = null
  let breakCount = 0
  let disabled = !config.useDaemon
  let shutDown = false
  let spawnCount = 0
  let requestCount = 0
  let queueTail = Promise.resolve()
  let sequence = 0
  /** @type {null | Promise<object | null>} background daemon start kicked off by {@link warm}. */
  let warmPromise = null

  function workDirectory() {
    const dir = config.dir()
    if (typeof dir !== 'string' || dir === '') throw engineError('desktop engine state directory is unavailable')
    mkdirSync(dir, { recursive: true })
    return dir
  }

  function nextId() {
    sequence += 1
    return `${process.pid}-${Date.now()}-${sequence}-${Math.random().toString(36).slice(2, 8)}`
  }

  function logLine(message) {
    if (!config.logger) return
    try { config.logger(`computer-use-windows: ${message}`) } catch {}
  }

  /** Serialize engine requests: the model may call tools in parallel, the engine may not. */
  function enqueue(task) {
    const run = queueTail.then(task, task)
    queueTail = run.then(() => {}, () => {})
    return run
  }

  function clearIdle() {
    if (!idleTimer) return
    clearTimeout(idleTimer)
    idleTimer = null
  }

  function scheduleIdle() {
    clearIdle()
    if (!config.idleTimeoutMs || config.idleTimeoutMs <= 0) return
    idleTimer = setTimeout(() => {
      idleTimer = null
      const handle = current
      if (!handle || handle.pending || !handle.ready) return
      logLine('idle timeout, stopping the daemon')
      killDaemon()
    }, config.idleTimeoutMs)
    if (typeof idleTimer.unref === 'function') idleTimer.unref()
  }

  /** Keep the daemon pipes from holding the Node event loop open while nothing is pending. */
  function setStreamsRef(handle, active) {
    for (const stream of [handle.child.stdin, handle.child.stdout, handle.child.stderr]) {
      if (!stream) continue
      try {
        if (active) stream.ref?.()
        else stream.unref?.()
      } catch {}
    }
  }

  function noteBreak() {
    breakCount += 1
    logLine(`daemon transport break ${breakCount}/${config.maxDaemonBreaks}`)
    if (breakCount >= config.maxDaemonBreaks) {
      disabled = true
      logLine('daemon disabled for this process; using the one-shot transport')
    }
  }

  function killDaemon() {
    const handle = current
    current = null
    clearIdle()
    if (!handle) return
    handle.closed = true
    try { handle.child.stdin?.end() } catch {}
    try { handle.child.kill() } catch {}
  }

  function settlePending(pending, error, value) {
    if (!pending || pending.settled) return
    pending.settled = true
    if (pending.timer) {
      clearTimeout(pending.timer)
      pending.timer = null
    }
    if (pending.handle.pending === pending) pending.handle.pending = null
    if (error) pending.reject(error)
    else pending.resolve(value)
  }

  async function readResult(pending) {
    const file = pending.responseFile
    let raw = ''
    for (let attempt = 0; attempt < 10 && raw === ''; attempt += 1) {
      try {
        raw = readFileSync(file, 'utf8')
      } catch {
        await sleep(10)
      }
    }
    try { unlinkSync(file) } catch {}
    raw = raw.replace(/^\uFEFF/, '').trim()
    if (!raw) throw engineError(`desktop engine produced no result (action: ${pending.action})`, 'DAEMON_NO_RESULT')
    try {
      return JSON.parse(raw)
    } catch (error) {
      throw engineError(`desktop engine returned invalid JSON (action: ${pending.action}): ${error.message}`, 'DAEMON_BAD_JSON')
    }
  }

  function failStartup(handle, message) {
    if (handle.startSettled) return
    handle.startSettled = true
    if (handle.startupTimer) {
      clearTimeout(handle.startupTimer)
      handle.startupTimer = null
    }
    if (current === handle) current = null
    handle.closed = true
    try { handle.child.stdin?.end() } catch {}
    try { handle.child.kill() } catch {}
    const reject = handle.startReject
    handle.startReject = null
    handle.startResolve = null
    if (reject) {
      const detail = handle.stderrLast ? `: ${handle.stderrLast}` : ''
      reject(engineError(`${message}${detail}`, 'DAEMON_START'))
    }
  }

  function onDaemonStdout(handle, chunk) {
    handle.buffer += chunk
    let index = handle.buffer.indexOf('\n')
    while (index >= 0) {
      const line = handle.buffer.slice(0, index).replace(/\r$/, '').trim()
      handle.buffer = handle.buffer.slice(index + 1)
      index = handle.buffer.indexOf('\n')
      if (line === '') continue
      if (!handle.ready) {
        const ready = /^ready\s+(\d+)\s+(\d+)\s+(\d+)/.exec(line)
        if (!ready) continue // diagnostic noise before the ready line
        handle.ready = true
        handle.startSettled = true
        handle.version = Number(ready[1])
        handle.pid = Number(ready[2])
        handle.startupMs = Number(ready[3])
        if (handle.startupTimer) {
          clearTimeout(handle.startupTimer)
          handle.startupTimer = null
        }
        setStreamsRef(handle, false)
        scheduleIdle()
        const resolve = handle.startResolve
        handle.startResolve = null
        if (resolve) resolve(handle)
        continue
      }
      const pending = handle.pending
      if (!pending || pending.settled) continue // ack for a request we already gave up on
      if (line === `done ${pending.id}`) {
        if (pending.timer) {
          clearTimeout(pending.timer)
          pending.timer = null
        }
        if (handle.pending === pending) handle.pending = null
        setStreamsRef(handle, false)
        scheduleIdle()
        readResult(pending).then(
          (value) => settlePending(pending, null, value),
          (error) => settlePending(pending, error),
        )
        continue
      }
      if (line === `fail ${pending.id}`) {
        const detail = handle.stderrLast ? `: ${handle.stderrLast}` : ''
        settlePending(pending, engineError(`desktop engine daemon could not process the request (action: ${pending.action})${detail}`, 'DAEMON_FAIL'))
        setStreamsRef(handle, false)
        scheduleIdle()
      }
      // every other stdout line is diagnostic noise and is ignored
    }
  }

  function onDaemonClose(handle, code, signal) {
    handle.closed = true
    if (!handle.ready) {
      failStartup(handle, `desktop engine daemon exited before it was ready (exit ${code}${signal ? `, ${signal}` : ''})`)
      return
    }
    if (current === handle) {
      current = null
      clearIdle()
    }
    setStreamsRef(handle, false)
    const pending = handle.pending
    if (pending) {
      const detail = handle.stderrLast ? `: ${handle.stderrLast}` : ''
      settlePending(pending, engineError(`desktop engine daemon exited unexpectedly (exit ${code})${detail}`, 'DAEMON_DIED'))
    }
  }

  function spawnDaemon() {
    return new Promise((resolve, reject) => {
      spawnCount += 1
      let child
      try {
        child = config.spawn(config.command, config.daemonArgs(config.script), {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
          ...(config.env ? { env: config.env } : {}),
        })
      } catch (error) {
        reject(engineError(`cannot start ${config.command}: ${error.message}`, 'DAEMON_START'))
        return
      }
      if (typeof child.unref === 'function') child.unref()
      const handle = {
        child,
        ready: false,
        closed: false,
        buffer: '',
        stderrLast: '',
        startupTimer: null,
        startSettled: false,
        startResolve: resolve,
        startReject: reject,
        pending: null,
        pid: null,
        version: null,
        startupMs: null,
      }
      current = handle
      handle.startupTimer = setTimeout(() => {
        failStartup(handle, `desktop engine daemon did not become ready within ${config.startupTimeoutMs} ms`)
      }, config.startupTimeoutMs)
      handle.startupTimer.unref?.()
      if (child.stdout) {
        child.stdout.setEncoding('utf8')
        child.stdout.on('data', (chunk) => onDaemonStdout(handle, chunk))
      }
      if (child.stderr) {
        child.stderr.setEncoding('utf8')
        let stderrBuffer = ''
        child.stderr.on('data', (chunk) => {
          stderrBuffer += chunk
          const lines = stderrBuffer.split(/\r?\n/)
          stderrBuffer = lines.pop() || ''
          const last = lines.map((entry) => entry.trim()).filter(Boolean).pop()
          if (last) handle.stderrLast = last.slice(0, 400)
        })
      }
      child.stdin?.on('error', () => {})
      child.on('error', (error) => {
        failStartup(handle, `cannot start ${config.command}: ${error.message}`)
      })
      child.on('close', (code, signal) => onDaemonClose(handle, code, signal))
    })
  }

  function ensureDaemon() {
    if (disabled) return Promise.reject(engineError('desktop engine daemon transport is disabled', 'DAEMON_DISABLED'))
    if (current && current.ready && !current.closed) return Promise.resolve(current)
    if (starting) return starting
    starting = spawnDaemon().then(
      (handle) => {
        starting = null
        return handle
      },
      (error) => {
        starting = null
        throw error
      },
    )
    return starting
  }

  function sendDaemonRequest(action, payload, dir) {
    return ensureDaemon().then((handle) => {
      requestCount += 1
      clearIdle()
      setStreamsRef(handle, true)
      const id = nextId()
      const responseFile = join(dir, `res-${id}.json`)
      const requestObject = { ...payload, id, responseFile }
      return new Promise((resolve, reject) => {
        const pending = {
          id,
          action,
          responseFile,
          handle,
          resolve,
          reject,
          timer: null,
          settled: false,
        }
        handle.pending = pending
        pending.timer = setTimeout(() => {
          settlePending(pending, engineError(`desktop engine timed out after ${config.requestTimeoutMs} ms (action: ${action})`, 'ENGINE_TIMEOUT'))
          killDaemon()
        }, config.requestTimeoutMs)
        try {
          const line = `${Buffer.from(JSON.stringify(requestObject), 'utf8').toString('base64')}\n`
          handle.child.stdin.write(line)
        } catch (error) {
          settlePending(pending, engineError(`cannot write to the desktop engine daemon (action: ${action}): ${error.message}`, 'DAEMON_DIED'))
          killDaemon()
        }
      })
    })
  }

  /** v1 one-shot transport, byte-compatible with the pre-v2 client. */
  function runOneShot(action, payload, dir) {
    requestCount += 1
    const id = nextId()
    const requestFile = join(dir, `req-${id}.json`)
    const responseFile = join(dir, `res-${id}.json`)
    writeFileSync(requestFile, JSON.stringify(payload), 'utf8')

    return new Promise((resolve, reject) => {
      let child
      try {
        child = config.spawn(
          config.command,
          config.oneShotArgs(config.script, requestFile, responseFile),
          {
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
            ...(config.env ? { env: config.env } : {}),
          },
        )
      } catch (error) {
        try { unlinkSync(requestFile) } catch {}
        reject(engineError(`cannot start ${config.command}: ${error.message}`))
        return
      }
      let stderr = ''
      let settled = false
      const finish = (fn, value) => {
        if (settled) return
        settled = true
        try { unlinkSync(requestFile) } catch {}
        try { unlinkSync(responseFile) } catch {}
        fn(value)
      }
      const timer = setTimeout(() => {
        try { child.kill() } catch {}
        finish(reject, engineError(`desktop engine timed out after ${config.requestTimeoutMs} ms (action: ${action})`))
      }, config.requestTimeoutMs)

      child.stderr.on('data', (chunk) => { stderr += chunk.toString() })
      child.on('error', (error) => {
        clearTimeout(timer)
        finish(reject, engineError(`cannot start ${config.command}: ${error.message}`))
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        let raw = ''
        try {
          if (existsSync(responseFile)) raw = readFileSync(responseFile, 'utf8')
        } catch {}
        raw = raw.replace(/^\uFEFF/, '').trim()
        if (!raw) {
          const detail = stderr.trim() ? `: ${stderr.trim().split('\n').slice(-4).join(' ')}` : ''
          finish(reject, engineError(`desktop engine produced no result (exit ${code}, action: ${action})${detail}`))
          return
        }
        let parsed
        try {
          parsed = JSON.parse(raw)
        } catch (error) {
          finish(reject, engineError(`desktop engine returned invalid JSON (action: ${action}): ${error.message}`))
          return
        }
        if (parsed && parsed.ok === false) {
          finish(reject, engineError(String(parsed.error || 'desktop engine reported a failure')))
          return
        }
        finish(resolve, parsed)
      })
    })
  }

  async function requestNow(action, params, exec) {
    if (shutDown) throw engineError('desktop engine client has been shut down')
    const dir = workDirectory()
    const payload = { action, stateFile: join(dir, `state-${sessionKey(exec)}.json`), ...params }

    if (disabled) return runOneShot(action, payload, dir)

    // At most two daemon attempts per call: the initial one plus a single respawn.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let value
      try {
        value = await sendDaemonRequest(action, payload, dir)
      } catch (error) {
        const code = error && error.engineCode
        if (code === 'ENGINE_TIMEOUT') {
          // Protocol: kill the daemon, reject this call, let the next call respawn.
          noteBreak()
          throw error
        }
        if (code === 'DAEMON_FAIL' || code === 'ENGINE_ERROR') throw error
        noteBreak()
        if (code === 'DAEMON_START') break // cannot start: serve this call one-shot
        if (disabled) break
        continue // the daemon died mid-call: one respawn attempt is allowed
      }
      breakCount = 0
      if (value && value.ok === false) {
        throw engineError(String(value.error || 'desktop engine reported a failure'), 'ENGINE_ERROR')
      }
      return value
    }

    logLine(`daemon transport failed for ${action}; falling back to one-shot`)
    return runOneShot(action, payload, dir)
  }

  function request(action, params, exec) {
    return enqueue(() => requestNow(action, params, exec))
  }

  /**
   * Start the daemon in the background so the model's first tool call arrives at a ready
   * engine instead of paying the ~1.2 s cold boot. Fire-and-forget: never throws, never
   * writes output, never blocks plugin load, and shares the single in-flight start with any
   * tool call that arrives while the boot is still running.
   */
  function warm() {
    if (shutDown || disabled) return null
    if (current && current.ready && !current.closed) return null
    if (!warmPromise) {
      warmPromise = ensureDaemon().then(
        (handle) => {
          warmPromise = null
          return handle
        },
        () => {
          warmPromise = null
          return null
        },
      )
    }
    return warmPromise
  }

  function shutdown() {
    if (shutDown) return
    shutDown = true
    clearIdle()
    killDaemon()
    untrack()
  }

  const untrack = trackShutdown(shutdown)

  return {
    request,
    warm,
    shutdown,
    stats() {
      return {
        spawns: spawnCount,
        requests: requestCount,
        breaks: breakCount,
        daemonDisabled: disabled,
        daemonPid: current && current.ready ? current.pid : null,
      }
    },
  }
}

function windowLine(window, index) {
  if (!window) return ''
  const name = window.process || window.class || 'unknown process'
  const rect = `${window.width}x${window.height} at (${window.x},${window.y})`
  const handle = window.hwnd !== undefined && window.hwnd !== null ? `, hwnd ${window.hwnd}` : ''
  return `${index !== undefined ? `${index}. ` : ''}"${window.title}" — ${name} (pid ${window.pid}${handle}), ${rect}${window.focused ? ' [has focus]' : ''}`
}

/** Compact engine-time note; below 400 ms it would just be noise. */
function engineSuffix(value) {
  const ms = Number(value && value.engineMs)
  return Number.isFinite(ms) && ms > 400 ? ` [engine ${Math.round(ms)} ms]` : ''
}

function uiNodeLine(node) {
  const bits = []
  bits.push(`${node.ref} d${node.depth} ${node.role}`)
  if (node.name) bits.push(`"${node.name}"`)
  if (node.id) bits.push(`id=${node.id}`)
  if (node.class) bits.push(`class=${node.class}`)
  if (node.w || node.h) bits.push(`${node.w}x${node.h}@${node.x},${node.y}`)
  if (node.off) bits.push('offscreen')
  if (Array.isArray(node.pat) && node.pat.length > 0) bits.push(`patterns=${node.pat.join('|')}`)
  return bits.join(' ')
}

function renderWindows(value) {
  const windows = Array.isArray(value && value.windows) ? value.windows : []
  if (windows.length === 0) return 'No visible top-level windows matched.'
  const lines = windows.map((window, index) => windowLine(window, index + 1))
  return [`${windows.length} visible window(s)${engineSuffix(value)}:`, ...lines].join('\n')
}

function renderLaunch(value) {
  const lines = []
  if (value.launched) {
    lines.push(`Launched "${value.resolved || 'target'}"${value.pid ? ` (pid ${value.pid}${value.process ? `, ${value.process}` : ''})` : ''}${engineSuffix(value)}.`)
  } else {
    lines.push(`An existing window already satisfied the request; launched nothing${engineSuffix(value)}.`)
  }
  if (value.window) lines.push(`Window: ${windowLine(value.window)}`)
  else lines.push('No matching window appeared within the wait budget. Call computer_windows to see what opened, or retry with a longer waitMs.')
  if (Array.isArray(value.notes) && value.notes.length > 0) lines.push(`How: ${value.notes.join('; ')}.`)
  return lines.join('\n')
}

function renderScreenshot(value) {
  const lines = [`Screenshot saved to ${value.path} (${value.width}x${value.height}, captured with ${value.method || 'screen'})${engineSuffix(value)}.`]
  if (value.window) lines.push(`Window: ${windowLine(value.window)}`)
  lines.push(`View it with read_image on that path. Coordinates you read off the image are in image pixels of ${value.width}x${value.height}; if the capture was scaled (${value.scaled ? 'yes' : 'no'}) prefer giving targets as xPct/yPct (percent of the window rectangle) so scaling never matters.`)
  return lines.join('\n')
}

function renderUi(value) {
  const nodes = Array.isArray(value && value.nodes) ? value.nodes : []
  const window = value && value.window ? value.window : {}
  const walkMs = Number(value && value.walkMs)
  const walk = Number.isFinite(walkMs) ? ` (walk ${Math.round(walkMs)} ms)` : ''
  const handle = window.hwnd !== undefined && window.hwnd !== null ? `, hwnd ${window.hwnd}` : ''
  const header = `UI Automation tree of "${window.title}" (pid ${window.pid}${handle}): ${value.total} node(s) matched, showing ${nodes.length} starting at offset ${value.offset}${walk}${value.nextOffset !== null && value.nextOffset !== undefined ? `; call again with offset ${value.nextOffset} for more` : ''}${engineSuffix(value)}.`
  const lines = nodes.map(uiNodeLine)
  const out = [header, ...lines]
  if (value.hint) out.push(`Note: ${value.hint}`)
  out.push('Pass a ref to computer_input to act on that element; refs stay valid for this session until your next computer_ui call.')
  return out.join('\n')
}

function renderObservedUi(ui) {
  const nodes = Array.isArray(ui.nodes) ? ui.nodes : []
  const walkMs = Number(ui.walkMs)
  const walk = Number.isFinite(walkMs) ? ` (walk ${Math.round(walkMs)} ms)` : ''
  const header = `Observed UI tree: ${ui.total} node(s) matched, showing ${nodes.length} starting at offset ${ui.offset}${walk}${ui.nextOffset !== null && ui.nextOffset !== undefined ? `; pass offset ${ui.nextOffset} to computer_ui for more` : ''}.`
  const out = [header, ...nodes.map(uiNodeLine)]
  if (ui.hint) out.push(`Note: ${ui.hint}`)
  out.push('These refs are already usable in computer_input.')
  return out.join('\n')
}

/** Observation captured in the same result as an action (protocol v2 `observe`). */
function renderObservation(observation) {
  const out = []
  if (!observation || typeof observation !== 'object') return out
  const shot = observation.screenshot
  if (shot && shot.path) {
    const bits = [`${shot.width}x${shot.height}`, shot.method || 'screen']
    if (shot.scaled) bits.push('scaled')
    if (Number.isFinite(Number(shot.ms))) bits.push(`${Math.round(Number(shot.ms))} ms`)
    out.push(`Observed screenshot: ${shot.path} (${bits.join(', ')}). View it with read_image.`)
  }
  const ui = observation.ui
  if (ui && Array.isArray(ui.nodes)) out.push(renderObservedUi(ui))
  return out
}

function renderSingleInput(value) {
  const parts = [`${value.kind}: ${value.applied || 'done'}`]
  if (value.ref) parts.push(`target=${value.ref}`)
  parts.push(value.matched ? 'element matched through UI Automation' : 'acted by coordinates')
  if (value.point) parts.push(`at (${value.point.x},${value.point.y})`)
  if (value.window) parts.push(`window: ${windowLine(value.window)}`)
  return parts.join('; ') + engineSuffix(value)
}

function renderSteps(value) {
  const steps = Array.isArray(value.steps) ? value.steps : []
  const okCount = steps.filter((step) => !step || step.ok !== false).length
  const totalMs = steps.reduce((sum, step) => sum + (step && Number.isFinite(Number(step.ms)) ? Number(step.ms) : 0), 0)
  const lines = [`input batch: ${okCount}/${steps.length} step(s) applied${engineSuffix(value)}`]
  steps.forEach((step, index) => {
    const bits = [`${index + 1}. ${(step && step.kind) || 'step'}: ${step && step.applied ? step.applied : (step && step.ok === false ? 'failed' : 'done')}`]
    if (step && step.ref) {
      bits.push(`target=${step.ref}`)
      if (step.matched === false) bits.push('coordinate fallback')
    }
    if (step && step.point) bits.push(`at (${step.point.x},${step.point.y})`)
    if (step && Number.isFinite(Number(step.chars)) && Number(step.chars) > 0) bits.push(`${Number(step.chars)} chars`)
    if (step && Number.isFinite(Number(step.ms))) bits.push(`${Math.round(Number(step.ms))} ms`)
    if (step && step.error) bits.push(`error: ${step.error}`)
    lines.push(bits.join('; '))
  })
  lines.push(`total: ${Math.round(totalMs)} ms`)
  if (value.window) lines.push(`window: ${windowLine(value.window)}`)
  return lines.join('\n')
}

function renderInput(value) {
  const action = Array.isArray(value && value.steps) ? renderSteps(value) : renderSingleInput(value)
  const observation = renderObservation(value && value.observation)
  return [action, ...observation].join('\n')
}

function renderWindowState(value) {
  const suffix = engineSuffix(value)
  if (value.closed) {
    const target = value.applied || value.window
    return target ? `Closed ${windowLine(target)}${suffix}.` : `The window closed${suffix}.`
  }
  const target = value.window || value.applied
  return `${value.action} applied${target ? `: ${windowLine(target)}` : ''}${suffix}`
}

const RESULT = { type: 'object', additionalProperties: true }

/** One batch step: same fields as a v1 single input plus `settleMs` and `hwnd`. */
const STEP_PARAMETERS = {
  kind: { type: 'string', enum: INPUT_KINDS },
  hwnd: { type: 'string' },
  ref: { type: 'string' },
  text: { type: 'string' },
  keys: { type: 'string' },
  x: { type: 'integer' },
  y: { type: 'integer' },
  xPct: { type: 'number' },
  yPct: { type: 'number' },
  button: { type: 'string', enum: ['left', 'right', 'middle'] },
  count: { type: 'integer' },
  delta: { type: 'integer' },
  toX: { type: 'integer' },
  toY: { type: 'integer' },
  mode: { type: 'string', enum: ['keys', 'value'] },
  submit: { type: 'boolean' },
  settleMs: { type: 'integer' },
}

/** Accept a window handle the way computer_windows / computer_ui report it (string), or a number. */
function windowHandle(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(Math.trunc(value))
  if (typeof value === 'string' && value.trim() !== '') return value.trim()
  return null
}

function cleanStep(step, index) {
  if (!step || typeof step !== 'object' || Array.isArray(step)) {
    throw new Error(`computer_input steps[${index}] must be an object`)
  }
  const clean = {}
  if (step.kind !== undefined) {
    if (typeof step.kind !== 'string' || !INPUT_KINDS.includes(step.kind)) {
      throw new Error(`unknown input kind "${String(step.kind)}" in steps[${index}]`)
    }
    clean.kind = step.kind
  }
  const hwnd = windowHandle(step.hwnd)
  if (hwnd) clean.hwnd = hwnd
  if (typeof step.ref === 'string' && step.ref.trim() !== '') clean.ref = step.ref.trim()
  if (typeof step.text === 'string') clean.text = step.text
  if (typeof step.keys === 'string') clean.keys = step.keys
  if (typeof step.x === 'number') clean.x = Math.trunc(step.x)
  if (typeof step.y === 'number') clean.y = Math.trunc(step.y)
  if (typeof step.xPct === 'number') clean.xPct = step.xPct
  if (typeof step.yPct === 'number') clean.yPct = step.yPct
  if (typeof step.button === 'string') clean.button = step.button
  if (typeof step.count === 'number') clean.count = Math.trunc(step.count)
  if (typeof step.delta === 'number') clean.delta = Math.trunc(step.delta)
  if (typeof step.toX === 'number') clean.toX = Math.trunc(step.toX)
  if (typeof step.toY === 'number') clean.toY = Math.trunc(step.toY)
  if (typeof step.mode === 'string') clean.mode = step.mode
  if (step.submit === true) clean.submit = true
  if (typeof step.settleMs === 'number') clean.settleMs = Math.trunc(step.settleMs)
  return clean
}

/**
 * Register the computer_* tools against one engine client.
 * @param ctx - preset plugin context carrying ctx.tools.
 * @param engine - transport client created by {@link createEngineClient}.
 */
export function applyWithEngine(ctx, engine) {
  ctx.tools.register({
    name: 'computer_windows',
    description: [
      'List the visible top-level windows on this Windows desktop: title, class, process, screen rectangle, and which one has focus.',
      'Call it first when you do not know what is open, or to learn the exact window title that computer_screenshot / computer_ui / computer_window should target.',
      'Every window includes an hwnd; pass that hwnd to the other computer_* tools to pin one exact window when several share a title (for example two untitled Notepads).',
      'Window targets are matched case-insensitively: an exact title wins, otherwise a substring of the title, process name, or window class.',
    ].join(' '),
    parameters: {
      query: { type: 'string', description: 'Optional substring of a window title or process name; only matching windows are returned.' },
    },
    output: { schema: RESULT, render: (_args, value) => text(renderWindows(value)) },
    presentCall: (args) => ({ card: 'generic', title: args && args.query ? `Find window "${args.query}"` : 'List desktop windows', kind: 'other' }),
    async execute(args, exec) {
      const value = await engine.request('windows', {}, exec)
      const query = args && typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
      if (query) {
        value.windows = (value.windows || []).filter((window) => String(window.title || '').toLowerCase().includes(query) || String(window.process || '').toLowerCase().includes(query) || String(window.class || '').toLowerCase().includes(query))
        value.count = value.windows.length
      }
      return value
    },
  })

  ctx.tools.register({
    name: 'computer_launch',
    description: [
      'Open an application, document, folder, or web page on this Windows desktop, or focus it when it is already open.',
      '`target` may be: an application name as it appears in the Start Menu or Microsoft Store ("微信", "记事本", "Google Chrome"), an executable or document path, or a URL ("https://...", or an "ms-settings:" style URI).',
      'An already-running window whose title or process matches the target is focused instead of starting a second copy; pass forceNew to override that.',
      'Returns the launched pid and the matching window (title, screen rectangle, and hwnd — pass that hwnd to the follow-up computer_input / computer_ui / computer_screenshot calls), waiting up to waitMs for the window to appear.',
    ].join(' '),
    parameters: {
      target: { type: 'string', required: true, description: 'Application name, Start Menu / Store app name, file path, folder path, or URL to open.' },
      args: { type: 'array', required: false, items: { type: 'string' }, description: 'Optional command-line arguments passed when launching an executable.' },
      waitMs: { type: 'integer', required: false, description: 'How long to wait for the window to appear, in milliseconds (default 8000).' },
      forceNew: { type: 'boolean', required: false, description: 'Launch a new instance even when a matching window already exists.' },
    },
    output: { schema: RESULT, render: (_args, value) => text(renderLaunch(value)) },
    presentCall: (args) => ({ card: 'generic', title: `Open ${args && args.target ? args.target : 'application'}`, kind: 'execute' }),
    async execute(args, exec) {
      if (!args || typeof args.target !== 'string' || args.target.trim() === '') {
        throw new Error('computer_launch requires a non-empty target')
      }
      const params = { target: args.target.trim() }
      if (Array.isArray(args.args) && args.args.length > 0) params.args = args.args.map(String)
      if (typeof args.waitMs === 'number') params.waitMs = Math.trunc(args.waitMs)
      if (args.forceNew === true) params.forceNew = true
      return engine.request('launch', params, exec)
    },
  })

  ctx.tools.register({
    name: 'computer_screenshot',
    description: [
      'Capture a screenshot of the whole desktop or of one window, returned as a file path to view with read_image.',
      'This is the ground truth for custom-drawn surfaces (WeChat, Qt, Electron, browser content) where the accessibility tree is empty.',
      'When `window` (or `hwnd`) is given the window is focused first and captured with PrintWindow, falling back to a screen capture.',
      'Use format=jpeg for fast verification shots (much quicker to encode, smaller file); keep png when you need exact pixel colours.',
      'Give it a path under the session working directory to keep the image with the task; otherwise it lands in the temp directory.',
      'After a computer_input batch, prefer the same-call `observe` option over a separate screenshot call.',
    ].join(' '),
    parameters: {
      window: { type: 'string', required: false, description: 'Window title (exact or substring). Omit to capture the entire virtual desktop.' },
      hwnd: { type: 'string', required: false, description: 'Window handle from computer_windows; disambiguates windows with identical titles (e.g. two untitled Notepads) and wins over window when both are given.' },
      path: { type: 'string', required: false, description: 'Absolute path of the image to write. Defaults to a timestamped file in the temp directory.' },
      maxWidth: { type: 'integer', required: false, description: 'Downscale so the image is at most this many pixels wide (default 1600, 0 disables scaling).' },
      method: { type: 'string', required: false, enum: ['auto', 'screen'], description: 'auto (default) tries PrintWindow for window captures; screen always copies from the desktop.' },
      format: { type: 'string', required: false, enum: SCREENSHOT_FORMATS, description: 'png (default, lossless) or jpeg (quality 82; much faster and smaller — ideal for act-and-verify shots).' },
      settleMs: { type: 'integer', required: false, description: 'Wait this long after focusing the window before capturing, in milliseconds (default 80).' },
    },
    output: { schema: RESULT, render: (_args, value) => text(renderScreenshot(value)) },
    presentCall: (args) => ({ card: 'generic', title: args && args.window ? `Screenshot of ${args.window}` : 'Desktop screenshot', kind: 'read' }),
    async execute(args, exec) {
      const params = {}
      if (args && typeof args.window === 'string' && args.window.trim() !== '') params.window = args.window.trim()
      const hwnd = windowHandle(args && args.hwnd)
      if (hwnd) params.hwnd = hwnd
      if (args && typeof args.path === 'string' && args.path.trim() !== '') params.path = args.path.trim()
      if (args && typeof args.path === 'string' && args.path.trim() !== '') params.path = args.path.trim()
      if (args && typeof args.maxWidth === 'number') params.maxWidth = Math.trunc(args.maxWidth)
      if (args && typeof args.method === 'string') params.method = args.method
      if (args && typeof args.format === 'string' && SCREENSHOT_FORMATS.includes(args.format)) params.format = args.format
      if (args && typeof args.settleMs === 'number') params.settleMs = Math.trunc(args.settleMs)
      return engine.request('screenshot', params, exec)
    },
  })

  ctx.tools.register({
    name: 'computer_ui',
    description: [
      'Dump the UI Automation tree of one window as a flat list of elements with a stable ref, depth, control role, visible name, automation id, class, screen bounds, and supported patterns.',
      'Target it by `window` title or by `hwnd` from computer_windows / computer_launch; hwnd wins when both are given and is the only way to inspect one of two windows with the same title.',
      'Use it when the application is a native Win32/WPF/UWP app: then computer_input can click refs instead of guessing coordinates.',
      'Custom-drawn surfaces (Qt/Electron/browser) expose almost nothing; the result says so and you should switch to computer_screenshot plus xPct/yPct input or keyboard shortcuts.',
      'Page a large tree with offset and maxNodes; refs remain valid for this session until the next computer_ui call.',
    ].join(' '),
    parameters: {
      window: { type: 'string', required: false, description: 'Window title (exact or substring) to inspect; the window is focused first. Optional when hwnd is given.' },
      hwnd: { type: 'string', required: false, description: 'Window handle from computer_windows; disambiguates windows with identical titles (e.g. two untitled Notepads) and wins over window when both are given.' },
      maxNodes: { type: 'integer', required: false, description: `Maximum nodes to return, 1-${MAX_UI_NODES} (default 120).` },
      maxDepth: { type: 'integer', required: false, description: 'Maximum visual nesting depth for returned nodes (default 30); nesting is derived from element rectangles, so it is approximate.' },
      offset: { type: 'integer', required: false, description: 'Skip this many matching nodes (paging).' },
      filter: { type: 'string', required: false, enum: ['all', 'interactive'], description: 'all (default) returns every control; interactive keeps only actionable controls and named roles.' },
    },
    output: { schema: RESULT, render: (_args, value) => text(renderUi(value)) },
    presentCall: (args) => ({ card: 'generic', title: `Inspect UI of ${args && args.window ? args.window : 'window'}`, kind: 'read' }),
    async execute(args, exec) {
      const hwnd = windowHandle(args && args.hwnd)
      const window = args && typeof args.window === 'string' ? args.window.trim() : ''
      if (!window && !hwnd) {
        throw new Error('computer_ui requires a window title or an hwnd')
      }
      const params = {}
      if (window) params.window = window
      if (hwnd) params.hwnd = hwnd
      if (typeof args.maxNodes === 'number') params.maxNodes = Math.trunc(args.maxNodes)
      if (typeof args.maxDepth === 'number') params.maxDepth = Math.trunc(args.maxDepth)
      if (typeof args.offset === 'number') params.offset = Math.trunc(args.offset)
      if (typeof args.filter === 'string') params.filter = args.filter
      return engine.request('uitree', params, exec)
    },
  })

  ctx.tools.register({
    name: 'computer_input',
    description: [
      'Send mouse and keyboard input to the desktop: click, type, press a key or shortcut, scroll, drag.',
      'Prefer acting in ONE batched call: pass `steps` to run several inputs in order and, with `observe`, capture the result in the same reply. Example — search a contact and verify in one call: steps [{kind:"key",keys:"ctrl+f"},{kind:"type",text:"Alice"},{kind:"key",keys:"enter"}], observe:"screenshot". This is the recommended way to do any short sequence (typ. 2-6 steps); when `steps` is present the top-level `kind` is optional.',
      '`observe` captures the target window after the action: "screenshot" returns a path to view with read_image, "ui" returns the accessibility tree, "both" returns both. Use it instead of a separate computer_screenshot / computer_ui call so act-and-verify is one call.',
      'Prefer a `ref` from the last computer_ui call: the matching element is invoked through UI Automation (or clicked at its center as a fallback).',
      'Without a usable ref, give `xPct`/`yPct` — the position as a percentage of the target window rectangle (0-100, from the screenshot) — which is immune to screenshot scaling and DPI, or absolute screen `x`/`y`.',
      'Pass `window` so the target window is focused before the input lands (for a batch, it is focused once before step 1); `hwnd` from computer_launch / computer_windows pins one exact window and wins over window. `type` sends arbitrary Unicode text including Chinese; `key` takes chords such as "ctrl+f", "enter", "alt+tab", "ctrl+shift+s".',
      'Typical messaging flow: one batch — key ctrl+f, type the contact name, key enter, type the message, key enter, observe screenshot.',
    ].join(' '),
    parameters: {
      kind: { type: 'string', required: false, enum: INPUT_KINDS, description: 'Which input to send for a single action. Optional when `steps` is given.' },
      steps: {
        type: 'array',
        required: false,
        description: 'Batch of 1-6 inputs executed in order in one engine call; a failing step aborts the rest. Each item accepts the same fields as a single action plus settleMs (pause after that step, default 60).',
        items: { type: 'object', properties: STEP_PARAMETERS },
      },
      observe: {
        type: 'string',
        required: false,
        enum: OBSERVE_MODES,
        description: 'After the input, also capture the target window in the same result: none (default), screenshot (path for read_image), ui (accessibility tree), or both. Use it to verify the action without a second call.',
      },
      ref: { type: 'string', required: false, description: 'Element ref from the last computer_ui call (e2, e7, ...).' },
      window: { type: 'string', required: false, description: 'Window title to focus before the input; defaults to the window captured by the last computer_ui call.' },
      hwnd: { type: 'string', required: false, description: 'Window handle from computer_windows; disambiguates windows with identical titles (e.g. two untitled Notepads) and wins over window when both are given.' },
      x: { type: 'integer', required: false, description: 'Absolute screen x coordinate (pixels).' },
      y: { type: 'integer', required: false, description: 'Absolute screen y coordinate (pixels).' },
      xPct: { type: 'number', required: false, description: 'Horizontal position as a percentage (0-100) of the target window rectangle, taken from a screenshot.' },
      yPct: { type: 'number', required: false, description: 'Vertical position as a percentage (0-100) of the target window rectangle, taken from a screenshot.' },
      text: { type: 'string', required: false, description: 'Text to type for kind=type. Unicode (Chinese) is supported.' },
      keys: { type: 'string', required: false, description: 'Key or chord for kind=key, for example "enter", "esc", "ctrl+f", "ctrl+v", "alt+tab".' },
      button: { type: 'string', required: false, enum: ['left', 'right', 'middle'], description: 'Mouse button for kind=click (default left).' },
      count: { type: 'integer', required: false, description: 'Click count for kind=click (2 double-clicks).' },
      delta: { type: 'integer', required: false, description: 'Wheel notches for kind=scroll; positive scrolls down, negative up (default 3).' },
      toX: { type: 'integer', required: false, description: 'Destination screen x for kind=drag.' },
      toY: { type: 'integer', required: false, description: 'Destination screen y for kind=drag.' },
      mode: { type: 'string', required: false, enum: ['keys', 'value'], description: 'kind=type: keys (default) emulates keystrokes; value sets the control value directly through UI Automation.' },
      submit: { type: 'boolean', required: false, description: 'kind=type: press Enter after the text.' },
    },
    output: { schema: RESULT, render: (_args, value) => text(renderInput(value)) },
    presentCall: (args) => {
      const count = args && Array.isArray(args.steps) ? args.steps.length : 0
      if (count > 0) return { card: 'generic', title: `Computer batch (${count} step${count === 1 ? '' : 's'})`, kind: 'execute' }
      return { card: 'generic', title: `Computer ${args && args.kind ? args.kind : 'input'}${args && args.ref ? ` ${args.ref}` : ''}`, kind: 'execute' }
    },
    async execute(args, exec) {
      if (!args) throw new Error('computer_input requires kind')
      const observed = typeof args.observe === 'string' && OBSERVE_MODES.includes(args.observe) ? args.observe : null
      const hwnd = windowHandle(args.hwnd)

      if (Array.isArray(args.steps) && args.steps.length > 0) {
        const params = { steps: args.steps.map(cleanStep) }
        if (typeof args.window === 'string' && args.window.trim() !== '') params.window = args.window.trim()
        if (hwnd) params.hwnd = hwnd
        if (observed && observed !== 'none') params.observe = observed
        return engine.request('input', params, exec)
      }

      if (typeof args.kind !== 'string') throw new Error('computer_input requires kind')
      const kind = args.kind
      if (!INPUT_KINDS.includes(kind)) throw new Error(`unknown input kind "${kind}"`)
      const params = { kind }
      if (typeof args.ref === 'string' && args.ref.trim() !== '') params.ref = args.ref.trim()
      if (typeof args.window === 'string' && args.window.trim() !== '') params.window = args.window.trim()
      if (hwnd) params.hwnd = hwnd
      if (typeof args.x === 'number') params.x = Math.trunc(args.x)
      if (typeof args.y === 'number') params.y = Math.trunc(args.y)
      if (typeof args.xPct === 'number') params.xPct = args.xPct
      if (typeof args.yPct === 'number') params.yPct = args.yPct
      if (typeof args.text === 'string') params.text = args.text
      if (typeof args.keys === 'string') params.keys = args.keys
      if (typeof args.button === 'string') params.button = args.button
      if (typeof args.count === 'number') params.count = Math.trunc(args.count)
      if (typeof args.delta === 'number') params.delta = Math.trunc(args.delta)
      if (typeof args.toX === 'number') params.toX = Math.trunc(args.toX)
      if (typeof args.toY === 'number') params.toY = Math.trunc(args.toY)
      if (typeof args.mode === 'string') params.mode = args.mode
      if (args.submit === true) params.submit = true
      if (observed && observed !== 'none') params.observe = observed
      return engine.request('input', params, exec)
    },
  })

  ctx.tools.register({
    name: 'computer_window',
    description: 'Change one window: focus it, maximize, minimize, restore, or close it. Use it to bring a target to the front before typing, or to finish work by closing what you opened.',
    parameters: {
      window: { type: 'string', required: false, description: 'Window title (exact or substring). Optional when hwnd is given.' },
      hwnd: { type: 'string', required: false, description: 'Window handle from computer_windows; disambiguates windows with identical titles (e.g. two untitled Notepads) and wins over window when both are given.' },
      operation: { type: 'string', required: true, enum: ['focus', 'maximize', 'minimize', 'restore', 'close'], description: 'What to do with the window.' },
    },
    output: { schema: RESULT, render: (_args, value) => text(renderWindowState(value)) },
    presentCall: (args) => ({ card: 'generic', title: `${args && args.operation ? args.operation : 'change'} window`, kind: 'other' }),
    async execute(args, exec) {
      const hwnd = windowHandle(args && args.hwnd)
      const window = args && typeof args.window === 'string' ? args.window.trim() : ''
      if (typeof args.operation !== 'string') throw new Error('computer_window requires an operation')
      if (!window && !hwnd) throw new Error('computer_window requires a window title or an hwnd')
      const params = { operation: args.operation }
      if (window) params.window = window
      if (hwnd) params.hwnd = hwnd
      return engine.request('window', params, exec)
    },
  })
}

/** The engine client shared by every tool in this plugin instance. */
let sharedClient = null

function sharedEngine() {
  if (!sharedClient) sharedClient = createEngineClient()
  return sharedClient
}

/**
 * Register the computer_* tools in the calling agent scope.
 * @param ctx - preset plugin context carrying ctx.tools.
 */
export function apply(ctx) {
  const engine = sharedEngine()
  applyWithEngine(ctx, engine)
  // This preset only loads in 操作电脑 mode, so pre-boot the engine while the user is still
  // typing: the model's first tool call then arrives at a ready daemon instead of paying the
  // ~1.2 s cold start. Deliberately fire-and-forget (never throws, never blocks plugin load).
  try { engine.warm() } catch {}
}