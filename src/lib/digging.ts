import { getTelegramUserId } from './telegram'

export interface DigTrack {
  id: string
  artist: string
  title: string
  slot?: string
}
export interface DigFind extends DigTrack {
  foundAt: string
}
const BASE = 'https://bigunderfm.pages.dev/'
const MAX_FINDS = 500
const clean = (v: unknown, length = 180) => typeof v === 'string' ? v.trim().slice(0, length) : ''
const isId = (id: string) => /^[\w-]{1,100}$/.test(id)
function storageKey() { return 'bfm_digging_v1_' + (getTelegramUserId() ?? 'web') }
function normalized(item: unknown): DigFind | null {
  if (!item || typeof item !== 'object') return null
  const i = item as Record<string, unknown>
  const id = clean(i.id, 100), artist = clean(i.artist), title = clean(i.title)
  if (!isId(id) || !artist || !title) return null
  const foundAt = clean(i.foundAt, 40)
  return { id, artist, title, slot: clean(i.slot, 60) || undefined, foundAt: Number.isFinite(Date.parse(foundAt)) ? new Date(foundAt).toISOString() : new Date().toISOString() }
}
export function readDigging(): DigFind[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(storageKey()) ?? '[]')
    if (!Array.isArray(list)) return []
    const seen = new Set<string>()
    return list.flatMap((item) => {
      const row = normalized(item)
      if (!row || seen.has(row.id)) return []
      seen.add(row.id)
      return [row]
    }).slice(0, MAX_FINDS)
  } catch { return [] }
}
export function writeDigging(items: DigFind[]): boolean {
  try { localStorage.setItem(storageKey(), JSON.stringify(items)); return true }
  catch { return false }
}
export function addDigFind(items: DigFind[], track: DigTrack): DigFind[] {
  if (items.some((item) => item.id === track.id)) return items
  const next = normalized({ ...track, foundAt: new Date().toISOString() })
  if (!next) return items
  return [next, ...items].slice(0, MAX_FINDS)
}
export function removeDigFind(items: DigFind[], id: string): DigFind[] {
  return items.filter((item) => item.id !== id)
}
export function createDigLink(find: DigFind): string {
  const url = new URL(typeof location !== 'undefined' && location.hostname.endsWith('.bigunderfm.pages.dev') ? location.origin : BASE)
  url.searchParams.set('dig', find.id)
  url.searchParams.set('artist', find.artist)
  url.searchParams.set('title', find.title)
  url.searchParams.set('found', find.foundAt)
  if (find.slot) url.searchParams.set('slot', find.slot)
  return url.toString()
}
export function sharedDigFind(): DigFind | null {
  try {
    const q = new URL(location.href).searchParams
    return normalized({ id: q.get('dig'), artist: q.get('artist'), title: q.get('title'), foundAt: q.get('found'), slot: q.get('slot') })
  } catch { return null }
}
export function digCode(id: string): string {
  return id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toUpperCase()
}
export function digDate(iso: string): string {
  return new Date(iso).toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow', day:'2-digit', month:'2-digit', year:'2-digit' })
}
export async function copyDigLink(link: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(link); return true } catch {
    const box = document.createElement('textarea')
    box.value = link
    box.setAttribute('readonly', '')
    box.style.position = 'fixed'
    box.style.opacity = '0'
    document.body.appendChild(box)
    box.select()
    try { return document.execCommand('copy') } catch { return false } finally { box.remove() }
  }
}
