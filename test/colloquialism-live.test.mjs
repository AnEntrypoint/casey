import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { liveColloquialismLines, colloquialismSection } from '../src/colloquialism/live.js'

const dir = mkdtempSync(path.join(tmpdir(), 'colloq-'))
const file = path.join(dir, 'c.json')

test('no file configured means no lines and no section', () => {
  assert.deepEqual(liveColloquialismLines({}), [])
  assert.deepEqual(colloquialismSection({}), [])
})

test('lines from the file are cleaned, capped and returned; an edited file is picked up without a restart', () => {
  writeFileSync(file, JSON.stringify({ lines: ['A one\nwith break', 'x'.repeat(900), 7, ''] }))
  const env = { CASEY_COLLOQUIALISM_FILE: file }
  const first = liveColloquialismLines(env)
  assert.equal(first.length, 2)
  assert.equal(first[0], 'A one with break')
  assert.equal(first[1].length, 400)
  writeFileSync(file, JSON.stringify({ lines: ['B two'] }))
  const later = new Date(Date.now() + 5000)
  utimesSync(file, later, later)
  assert.deepEqual(liveColloquialismLines(env, later.getTime()), ['B two'])
  assert.deepEqual(colloquialismSection(env, later.getTime()), ['', 'B two'])
})

test('a file older than a day, a missing file and bad JSON all give no lines', () => {
  const env = { CASEY_COLLOQUIALISM_FILE: file }
  assert.deepEqual(liveColloquialismLines(env, Date.now() + 2 * 24 * 3600e3), [])
  assert.deepEqual(liveColloquialismLines({ CASEY_COLLOQUIALISM_FILE: path.join(dir, 'none.json') }), [])
  writeFileSync(file, '{not json')
  assert.deepEqual(liveColloquialismLines(env, Date.now() + 10000), [])
})
