import test from 'node:test'
import assert from 'node:assert/strict'
import {generatedTaskId, optionalTaskId} from '../src/task-id.ts'

test('should generate a readable task id', () => {
  assert.match(generatedTaskId(), /^task-\d{8}-[0-9a-f]{8}$/)
})

test('should accept a caller supplied task id and ignore blanks', () => {
  assert.equal(optionalTaskId('task-20261202-abcd'), 'task-20261202-abcd')
  assert.equal(optionalTaskId(''), undefined)
  assert.equal(optionalTaskId(undefined), undefined)
})

test('should reject non-text or unsafe task ids', () => {
  assert.throws(() => optionalTaskId(12), /taskId 必须是文本/)
  assert.throws(() => optionalTaskId('a'.repeat(65)), /taskId/)
  assert.throws(() => optionalTaskId('task id with space'), /taskId/)
})
