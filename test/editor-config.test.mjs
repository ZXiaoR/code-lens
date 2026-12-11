import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

// tsc -p can succeed while an editor silently uses an inferred project.
// Exercise the actual TS language-service protocol, including project discovery.
test('editor discovers the backend root config and keeps the frontend in its own project', { timeout: 20000 }, async () => {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const child = spawn(process.execPath, [path.join(root, 'web/node_modules/typescript/lib/tsserver.js'),
    '--useInferredProjectPerProjectRoot', '--disableAutomaticTypingAcquisition'],
    { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] })
  const exited = new Promise(resolve => child.once('close', resolve))
  const pending = new Map()
  let sequence = 0, stderr = ''
  child.stderr.on('data', data => { stderr += data })
  const lines = readline.createInterface({ input: child.stdout })
  lines.on('line', line => {
    if (!line.startsWith('{')) return
    const message = JSON.parse(line)
    if (message.type !== 'response') return
    const waiter = pending.get(message.request_seq)
    if (!waiter) return
    pending.delete(message.request_seq); clearTimeout(waiter.timer)
    if (message.success) waiter.resolve(message.body)
    else waiter.reject(new Error(message.message))
  })
  const write = (command, args) => {
    const seq = ++sequence
    child.stdin.write(JSON.stringify({ seq, type: 'request', command, arguments: args }) + '\n')
    return seq
  }
  const request = (command, args) => new Promise((resolve, reject) => {
    const seq = write(command, args)
    const timer = setTimeout(() => reject(new Error(`TS server timed out: ${command} ${stderr}`)), 10000)
    pending.set(seq, { resolve, reject, timer })
  })
  try {
    // Reproduce the stricter inferred-project defaults often used by editors;
    // a properly discovered configured project must override these defaults.
    await request('compilerOptionsForInferredProjects', { options: { strict: true, types: [] }, projectRootPath: root })
    for (const [relative, config] of [
      ['server/code/tree.ts', 'tsconfig.json'],
      ['cli/main.ts', 'tsconfig.json'],
      ['web/src/App.tsx', 'web/tsconfig.json'],
    ]) {
      const file = path.join(root, relative)
      write('open', { file, projectRootPath: root })
      const info = await request('projectInfo', { file, needFileNameList: false })
      assert.equal(info.configFileName, path.join(root, config), relative + ' must belong to the expected project')
      const diagnostics = await request('semanticDiagnosticsSync', { file })
      assert.deepEqual(diagnostics, [], relative + ': ' + JSON.stringify(diagnostics))
    }
  } finally {
    for (const waiter of pending.values()) clearTimeout(waiter.timer)
    lines.close(); child.kill('SIGTERM'); await exited
  }
})
