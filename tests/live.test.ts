import { expect, test } from 'claude-code/testing'
import { fileDiff, changeStarts } from '../hooks/live'

const show = (before: string, after: string) => fileDiff(before, after).map(l => `${l.kind}${l.text}`)

test('live edits: the whole file shows, with a changed line as - then + in place', () => {
  expect(show('a\nb\nc\n', 'a\nB\nc\n')).toEqual([' a', '-b', '+B', ' c'])
})

test('live edits: two separate changes stay two changes, with the lines between them unchanged', () => {
  const before = ['1', '2', '3', '4', '5', '6', '7', '8'].join('\n')
  const after = ['1', 'two', '3', '4', '5', '6', 'new', '7', '8'].join('\n')
  const lines = fileDiff(before, after)
  expect(lines.map(l => `${l.kind}${l.text}`)).toEqual([' 1', '-2', '+two', ' 3', ' 4', ' 5', ' 6', '+new', ' 7', ' 8'])
  expect(changeStarts(lines)).toEqual([1, 7])
  const added = lines.find(l => l.text === 'new')
  expect([added?.old, added?.new]).toEqual([7, 7])
})

test('live edits: a new file is all added, CRLF matches LF, no change gives nothing', () => {
  expect(show('', 'x\ny\n')).toEqual(['+x', '+y'])
  expect(fileDiff('a\r\nb\r\n', 'a\nb\n')).toEqual([])
})
