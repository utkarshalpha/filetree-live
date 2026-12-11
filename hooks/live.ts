import type { EngineInterface } from 'claude-code'
import { previewing, settings, machine } from './state'
import { get, patch } from './store'
import { inside, posix } from './tree'
import { resolve } from './git'
import { cwdOf } from './util'
import { PANE } from './consts'
import type { DiffLine } from './diff'

// Live edits: when Claude edits or writes a file under the tree root while the
// pane is shown, the pane's preview switches to that change, drawn as a diff
// (added lines green, removed lines red) with a few lines of context around it.

const CONTEXT = 3
const MAX_LINES = 2_000
const MAX_CHARS = 1_000_000

async function pathOf($: EngineInterface, file: string): Promise<string> {
  return resolve(await cwdOf($), posix(file), machine.home)
}

async function textOf($: EngineInterface, path: string): Promise<string | null> {
  try {
    const st = await $.fs.stat(path)
    if (st.kind !== 'file' || (typeof st.size === 'number' && st.size > MAX_CHARS)) return null
    return String(await $.fs.read(path))
  } catch {
    return null
  }
}

// The file's text before the tool runs: '' for a file that does not exist yet,
// undefined when live edits are off or the file is too big or unreadable.
export async function liveBefore($: EngineInterface, file: string): Promise<string | undefined> {
  if (!settings.liveEdits) return undefined
  const path = await pathOf($, file)
  const kind = await $.fs.stat(path).then(st => st.kind, () => '')
  if (!kind) return ''
  const text = await textOf($, path)
  return text ?? undefined
}

export function liveDiff(before: string, after: string, context = CONTEXT): DiffLine[] {
  const a = before ? before.replace(/\r\n?/g, '\n').split('\n') : []
  const b = after ? after.replace(/\r\n?/g, '\n').split('\n') : []
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  if (head === a.length && head === b.length) return []
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const out: DiffLine[] = []
  for (let i = Math.max(0, head - context); i < head; i++) out.push({ kind: ' ', text: a[i] ?? '', old: i + 1, new: i + 1 })
  const aEnd = a.length - tail
  const bEnd = b.length - tail
  for (let i = head; i < aEnd; i++) out.push({ kind: '-', text: a[i] ?? '', old: i + 1, new: head + 1 })
  for (let j = head; j < bEnd; j++) out.push({ kind: '+', text: b[j] ?? '', old: aEnd + 1, new: j + 1 })
  for (let k = 0; k < Math.min(context, tail); k++) out.push({ kind: ' ', text: b[bEnd + k] ?? '', old: aEnd + k + 1, new: bEnd + k + 1 })
  return out.slice(0, MAX_LINES)
}

export type LiveEdit = { path: string; at: number; added: number; removed: number; isNew: boolean; diff: DiffLine[] }

const HISTORY = 30
export const live: { edits: LiveEdit[]; index: number } = { edits: [], index: -1 }

// The live edit on screen now, if the preview shows one.
export function liveShown(): LiveEdit | null {
  const cur = live.edits[live.index]
  return cur && previewing.previewed?.diff === cur.diff ? cur : null
}

async function showEdit($: EngineInterface, edit: LiveEdit): Promise<void> {
  const note = `edit ${live.index + 1} of ${live.edits.length}  ·  line ${edit.at}  ·  +${edit.added} -${edit.removed}${edit.isNew ? '  ·  new file' : ''}`
  previewing.previewed = { path: edit.path, text: '', note, diff: edit.diff }
  await patch($, () => ({ preview: edit.path, previewTop: 0, selected: edit.path, cursor: edit.path }))
}

// Left and right in a live edit: the previous or next of Claude's edits; left
// past the first one goes back to the tree.
export async function liveStep($: EngineInterface, dir: 1 | -1): Promise<boolean> {
  if (!liveShown()) return false
  const to = live.index + dir
  if (to < 0) return false
  if (to >= live.edits.length) return true
  live.index = to
  const edit = live.edits[to]
  if (edit) await showEdit($, edit)
  return true
}

export async function showLive($: EngineInterface, file: string, before: string): Promise<void> {
  if (!settings.liveEdits) return
  const shown = (await $.ui.panes().catch(() => [])).find(p => p.id === PANE)?.isShown ?? false
  if (!shown) return
  const path = await pathOf($, file)
  const t = await get($)
  if (!inside(t.root, path) || path === t.root) return
  const after = await textOf($, path)
  if (after === null) return
  const lines = liveDiff(before, after)
  if (!lines.length) return
  const edit: LiveEdit = {
    path,
    at: lines.find(l => l.kind !== ' ')?.new ?? 1,
    added: lines.filter(l => l.kind === '+').length,
    removed: lines.filter(l => l.kind === '-').length,
    isNew: !before,
    diff: lines,
  }
  live.edits = [...live.edits, edit].slice(-HISTORY)
  live.index = live.edits.length - 1
  await showEdit($, edit)
}
