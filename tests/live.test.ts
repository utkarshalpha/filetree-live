import { expect, test } from 'claude-code/testing'
import { liveDiff } from '../hooks/live'

test('live edits: a changed line shows as - then + with context around it', () => {
  const before = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].join('\n')
  const after = ['a', 'b', 'c', 'd', 'E', 'f', 'g', 'h'].join('\n')
  const lines = liveDiff(before, after)
  expect(lines.map(l => `${l.kind}${l.text}`)).toEqual([' b', ' c', ' d', '-e', '+E', ' f', ' g', ' h'])
  expect(lines.find(l => l.kind === '+')?.new).toBe(5)
  expect(lines.find(l => l.kind === '-')?.old).toBe(5)
})

test('live edits: an added line has no removed line, a new file is all added, CRLF matches LF, no change gives nothing', () => {
  const added = liveDiff('a\nb\nc', 'a\nb\nNEW\nc')
  expect(added.filter(l => l.kind === '-').length).toBe(0)
  expect(added.filter(l => l.kind === '+').map(l => [l.text, l.new])).toEqual([['NEW', 3]])
  expect(liveDiff('', 'x\ny').map(l => `${l.kind}${l.text}`)).toEqual(['+x', '+y'])
  expect(liveDiff('a\r\nb', 'a\nb')).toEqual([])
})
