import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const lint = fileURLToPath(new URL('../scripts/lint.mjs', import.meta.url))

test('lint finds its deployment config by itself when CASEY_CONFIG_DIR is not set', () => {
  const env = { ...process.env }
  delete env.CASEY_CONFIG_DIR
  const out = spawnSync(process.execPath, [lint], { env, encoding: 'utf8', cwd: '/' })
  assert.equal(out.stdout.includes('thatcher.config.yml'), false, out.stdout)
  assert.equal(out.status, 0, out.stdout + out.stderr)
})
