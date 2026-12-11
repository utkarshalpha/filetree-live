import type { EngineInterface } from 'claude-code'
import { previewing, settings, machine } from './state'
import { get, patch } from './store'
import { posix } from './tree'
import { resolve } from './git'
import { cwdOf } from './util'
import type { DiffLine } from './diff'
import { ancestorsOf } from './tree'

// Live edits: Claude's Edit and Write calls are remembered per file. While
// Claude works the tree only lights the files up, as before. When the person
// opens one of those files, the preview shows the whole file with Claude's
// added lines in green and removed lines in red, scrolled to the first change;
// left and right step between the changes, d shows the plain file.

const MAX_CHARS = 1_000_000
const MAX_CELLS = 4_000_000
const LEAD = 3

type Change = { base: string; turn: number }

export const live = {
  turn: 0,
  edited: -1,
  changes: new Map<string, Change>(),
  counts: new Map<string, [number, number]>(),
  plain: new Set<string>(),
}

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

export function liveTurn(): void {
  live.turn++
}

// The file's text before the tool runs: '' for a file that does not exist yet,
// undefined when live edits are off or the file is too big or unreadable.
export async function liveBefore($: EngineInterface, file: string): Promise<string | undefined> {
  if (!settings.liveEdits) return undefined
  const path = await pathOf($, file)
  const kind = await $.fs.stat(path).then(st => st.kind, () => '')
  if (!kind) return ''
  return (await textOf($, path)) ?? undefined
}

// Remembers what the file looked like before Claude's first edit to it in this
// turn, so opening it shows everything Claude changed in the turn.
export async function noteLive($: EngineInterface, file: string, before: string): Promise<void> {
  if (!settings.liveEdits) return
  const path = await pathOf($, file)
  if (live.edited !== live.turn) {
    live.edited = live.turn
    live.changes.clear()
    live.counts.clear()
  }
  const known = live.changes.get(path)
  const base = known ? known.base : before
  if (!known) live.changes.set(path, { base: before, turn: live.turn })
  live.plain.delete(path)
  if (live.changes.size > 200) live.changes.delete(live.changes.keys().next().value ?? path)
  if (previewing.previewed?.path === path && previewing.previewed.live) previewing.previewed = null
  const after = await textOf($, path)
  if (after !== null) {
    const diff = fileDiff(base, after)
    if (diff.length) live.counts.set(path, [diff.filter(l => l.kind === '+').length, diff.filter(l => l.kind === '-').length])
    else live.counts.delete(path)
  }
  void $.ui.invalidate('ui.render')
}

function splitLines(text: string): string[] {
  if (!text) return []
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

// A line diff of the whole file: every line, unchanged ones included, so the
// preview reads as the file itself with the changes coloured in.
export function fileDiff(before: string, after: string): DiffLine[] {
  const a = splitLines(before)
  const b = splitLines(after)
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  if (head === a.length && head === b.length) return []
  const out: DiffLine[] = []
  let oldNo = 1
  let newNo = 1
  const del = (t: string) => out.push({ kind: '-', text: t, old: oldNo++, new: newNo })
  const add = (t: string) => out.push({ kind: '+', text: t, old: oldNo, new: newNo++ })
  const same = (t: string) => out.push({ kind: ' ', text: t, old: oldNo++, new: newNo++ })
  for (let i = 0; i < head; i++) same(a[i] ?? '')
  const am = a.slice(head, a.length - tail)
  const bm = b.slice(head, b.length - tail)
  const n = am.length
  const m = bm.length
  if (n * m > MAX_CELLS) {
    am.forEach(del)
    bm.forEach(add)
  } else {
    // Longest common subsequence, filled from the end so the walk runs forward.
    const w = m + 1
    const lcs = new Uint32Array((n + 1) * w)
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * w + j] = am[i] === bm[j] ? (lcs[(i + 1) * w + j + 1] ?? 0) + 1 : Math.max(lcs[(i + 1) * w + j] ?? 0, lcs[i * w + j + 1] ?? 0)
      }
    }
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (am[i] === bm[j]) {
        same(am[i] ?? '')
        i++
        j++
      } else if ((lcs[(i + 1) * w + j] ?? 0) >= (lcs[i * w + j + 1] ?? 0)) del(am[i++] ?? '')
      else add(bm[j++] ?? '')
    }
    while (i < n) del(am[i++] ?? '')
    while (j < m) add(bm[j++] ?? '')
  }
  for (let k = a.length - tail; k < a.length; k++) same(a[k] ?? '')
  return out
}

// The indexes in a diff where each run of changed lines starts.
export function changeStarts(lines: DiffLine[]): number[] {
  const out: number[] = []
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]?.kind === ' ') continue
    if (i === 0 || lines[i - 1]?.kind === ' ') out.push(i)
  }
  return out
}

const marksOf = (lines: DiffLine[]) => changeStarts(lines).map(i => Math.max(0, i - LEAD))

export type LivePreview = { path: string; text: string; note: string; diff: DiffLine[]; live: true; top: number }

// What loadPreview shows for a file Claude changed: the whole file with the
// changes coloured, or null to show it plainly.
export async function livePreview($: EngineInterface, path: string): Promise<LivePreview | null> {
  if (!settings.liveEdits) return null
  const change = live.changes.get(path)
  if (!change) return null
  if (live.plain.has(path)) {
    live.plain.delete(path)
    return null
  }
  const after = await textOf($, path)
  if (after === null) return null
  const diff = fileDiff(change.base, after)
  if (!diff.length) return null
  const starts = changeStarts(diff)
  const added = diff.filter(l => l.kind === '+').length
  const removed = diff.filter(l => l.kind === '-').length
  const note = `Claude changed ${starts.length} place${starts.length === 1 ? '' : 's'}  ·  +${added} -${removed}${change.base ? '' : '  ·  new file'}`
  return { path, text: '', note, diff, live: true, top: marksOf(diff)[0] ?? 0 }
}

export function liveShown(): boolean {
  return Boolean(previewing.previewed?.live)
}

// Left and right in a changed file: the previous or next change. False when
// there is none to the left, so left can go back to the tree.
export async function liveStep($: EngineInterface, dir: 1 | -1): Promise<boolean> {
  const p = previewing.previewed
  if (!p?.live || !p.diff) return false
  const t = await get($)
  const marks = marksOf(p.diff)
  const to = dir > 0 ? marks.find(i => i > t.previewTop) : [...marks].reverse().find(i => i < t.previewTop)
  if (to === undefined) return dir > 0
  await patch($, () => ({ previewTop: to }))
  return true
}

// Which change the view is on, for the header: "2 of 5".
export function liveAt(top: number): string {
  const p = previewing.previewed
  if (!p?.live || !p.diff) return ''
  const marks = marksOf(p.diff)
  let at = 1
  marks.forEach((m, k) => {
    if (m <= top) at = k + 1
  })
  return `${at} of ${marks.length}`
}

// When a reply finishes: fold the tree down to the folders holding the files
// Claude changed, so those files and their +/- counts are what shows.
export async function liveDone($: EngineInterface): Promise<void> {
  if (!settings.liveEdits || live.edited !== live.turn || !live.counts.size) return
  const t = await get($)
  const paths = [...live.counts.keys()].filter(p => p.startsWith(`${t.root}/`))
  if (!paths.length) return
  const open = [...new Set(paths.flatMap(p => ancestorsOf(p, t.root)))]
  await patch($, () => ({ expanded: open, preview: '', previewTop: 0, cursor: paths[0] ?? t.cursor }))
}
