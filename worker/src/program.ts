// Database side of the autorotation: loads the library for rotation.ts,
// keeps the on-air log (`program`) planned ahead, and answers "what is on
// now / next" for the app and the admin tab.
import type { Env } from './env'
import { GREET_FROM } from './util'
import {
  NEW_FOR_MS,
  STATION_UTC_OFFSET_MIN,
  activeSlot,
  nextSlotChange,
  pickNext,
  poolFor,
  type Pick,
  type PlayKind,
  type RFolder,
  type RPlayed,
  type RSlot,
  type RTrack,
} from './rotation'

// Planned this far ahead, topped up once less than REPLAN_LEFT_MS remains.
// Planning reads the whole library, so it must not run every minute (D1's
// free plan counts rows read).
const PLAN_AHEAD_MS = 60 * 60_000
const REPLAN_LEFT_MS = 25 * 60_000
const KEEP_MS = 7 * 86_400_000
const RECENT_PLAYS = 30
// Auto-hits: see autoHitIds.
const AUTO_HIT_DAYS = 7
const AUTO_HIT_LIKES = 5
const AUTO_HIT_MAX = 30
// Liquidsoap's queue is kept this long while the VPS is on air.
const VPS_QUEUE_TARGET = 2

interface Library {
  tracks: RTrack[]
  folders: RFolder[]
  slots: RSlot[]
  filePaths: Map<string, string>
  /** Seconds, for every enabled track including announcements (which the rotation never sees). */
  durations: Map<string, number>
  stories: Map<string, { id: string; duration: number; title: string; artist: string; filePath: string }>
  cinema: CinemaSession[]
}

type SlotRow = { id: string; folder_id: string; title: string; days: string; start_minute: number; end_minute: number; priority: number }

function toSlot(r: SlotRow): RSlot {
  return { id: r.id, folderId: r.folder_id, title: r.title, days: r.days, startMinute: r.start_minute, endMinute: r.end_minute, priority: r.priority }
}

async function loadLibrary(env: Env): Promise<Library> {
  const [tracksRes, linksRes, foldersRes, slotsRes, demosRes] = await env.DB.batch([
    env.DB.prepare(
      `select t.id, t.title, t.artist, t.file_path, t.duration_seconds, t.kind, t.is_hit, t.created_at
       from playlist_items p join tracks t on t.id = p.track_id where t.is_enabled = 1`,
    ),
    env.DB.prepare('select folder_id, track_id from folder_tracks'),
    env.DB.prepare('select id, name, kind from folders'),
    env.DB.prepare('select id, folder_id, title, days, start_minute, end_minute, priority from schedule_slots'),
    env.DB.prepare("select track_id from demos where status = 'demo'"),
  ])
  const byTrack = new Map<string, string[]>()
  // An accepted demo that nobody filed elsewhere plays only in DEMO HOUR,
  // never as an ordinary new upload in the day's rotation.
  for (const d of (demosRes.results as { track_id: string }[])) byTrack.set(d.track_id, ['show-demo'])
  const filed = new Set<string>()
  for (const l of linksRes.results as { folder_id: string; track_id: string }[]) {
    // Folders someone chose replace the DEMO HOUR default.
    if (!filed.has(l.track_id)) {
      filed.add(l.track_id)
      byTrack.delete(l.track_id)
    }
    const list = byTrack.get(l.track_id) ?? []
    list.push(l.folder_id)
    byTrack.set(l.track_id, list)
  }
  const filePaths = new Map<string, string>()
  const durations = new Map<string, number>()
  const seen = new Set<string>()
  const tracks: RTrack[] = []
  for (const r of tracksRes.results as {
    id: string
    title: string
    artist: string
    file_path: string
    duration_seconds: number
    kind: string
    is_hit: number
    created_at: string
  }[]) {
    if (seen.has(r.id)) continue
    seen.add(r.id)
    filePaths.set(r.id, r.file_path)
    durations.set(r.id, Math.max(1, r.duration_seconds))
    // Announcements air only by timer.
    if (r.kind === 'promo') continue
    // Listener greetings play like jingles, between tracks, from the start of the season.
    if (r.kind === 'greeting' && Date.now() < GREET_FROM) continue
    tracks.push({
      id: r.id,
      title: r.title,
      artist: r.artist,
      duration: Math.max(1, r.duration_seconds),
      kind: r.kind === 'jingle' || r.kind === 'greeting' ? 'jingle' : 'track',
      isHit: r.is_hit === 1,
      createdAt: Date.parse(r.created_at) || 0,
      folderIds: byTrack.get(r.id) ?? [],
    })
  }
  const storyRows = await env.DB.prepare("select substr(s.key, 14) as target_id, t.id, t.duration_seconds, t.title, t.artist, t.file_path from settings s join tracks t on t.id = s.value where s.key like 'record_story:%' and t.kind = 'promo' and t.is_enabled = 1 and t.duration_seconds between 1 and 90").all<{target_id: string; id: string; duration_seconds: number; title: string; artist: string; file_path: string}>()
  const stories = new Map(storyRows.results.map(r => [r.target_id, {id:r.id, duration:r.duration_seconds, title:r.title, artist:r.artist, filePath:r.file_path}]))
  const cinemaSetting = await env.DB.prepare("select value from settings where key = 'cinema_sessions'").first<{value: string}>()
  return {
    stories,
    cinema: parseCinema(cinemaSetting?.value, Date.now()),
    tracks,
    folders: (foldersRes.results as { id: string; name: string; kind: string }[]).map((f) => ({
      id: f.id,
      name: f.name,
      kind: f.kind === 'show' ? 'show' : 'mood',
    })),
    slots: (slotsRes.results as SlotRow[]).map(toSlot),
    filePaths,
    durations,
  }
}

/**
 * Hits by listeners: every fifth like a track collects (the 5th, 10th, 15th...)
 * makes it a hit for a week from that like. One like per person, so this
 * counts people; no state to keep - it is read straight off the likes.
 */
export async function autoHitIds(env: Env, now: number): Promise<string[]> {
  const since = new Date(now - AUTO_HIT_DAYS * 86_400_000).toISOString()
  const { results } = await env.DB.prepare(
    `select distinct track_id from (
       select track_id, created_at, row_number() over (partition by track_id order by created_at) as rn from track_likes
     ) where rn % ? = 0 and created_at >= ? limit ?`,
  )
    .bind(AUTO_HIT_LIKES, since, AUTO_HIT_MAX)
    .all<{ track_id: string }>()
  return results.map((r) => r.track_id)
}

interface Planner {
  lib: Library
  recent: RPlayed[]
  lastPlayed: Map<string, number>
  autoHits: Set<string>
  /** Seeded randomness for the emergency plan (the same for every listener). */
  rng?: () => number
}

async function loadPlanner(env: Env, now: number): Promise<Planner> {
  const lib = await loadLibrary(env)
  const [lastRes, recentRes] = await env.DB.batch([
    env.DB.prepare('select track_id, max(starts_at) as m from program where starts_at > ? group by track_id').bind(
      new Date(now - KEEP_MS).toISOString(),
    ),
    env.DB.prepare('select track_id, starts_at, kind from program order by starts_at desc limit ?').bind(RECENT_PLAYS),
  ])
  const lastPlayed = new Map<string, number>()
  for (const r of lastRes.results as { track_id: string; m: string }[]) lastPlayed.set(r.track_id, Date.parse(r.m))
  const recent = (recentRes.results as { track_id: string; starts_at: string; kind: string }[])
    .map((r) => ({ trackId: r.track_id, startsAt: Date.parse(r.starts_at), kind: r.kind as PlayKind }))
    .reverse()
  return { lib, recent, lastPlayed, autoHits: new Set(await autoHitIds(env, now)) }
}

interface Planned {
  trackId: string
  startsAt: number
  endsAt: number
  kind: PlayKind
  slotTitle: string
  timerAt?: number
}

function pickAt(p: Planner, at: number): Pick | null {
  return pickNext({
    tracks: p.lib.tracks,
    folders: p.lib.folders,
    slots: p.lib.slots,
    recent: p.recent,
    lastPlayed: p.lastPlayed,
    autoHitIds: p.autoHits,
    now: at,
    rng: p.rng,
  })
}

/** Records a play in the planner's memory, so the next pick knows about it. */
function note(p: Planner, trackId: string, at: number, kind: PlayKind): void {
  p.recent.push({ trackId, startsAt: at, kind })
  if (p.recent.length > RECENT_PLAYS) p.recent.shift()
  p.lastPlayed.set(trackId, at)
}

function storyBefore(p: Planner, next: Planned, timerAt?: number): Planned | null {
  const story = p.lib.stories.get(next.trackId);
  if (!story || next.kind === 'jingle' || next.kind === 'timer') return null;
  const start = next.startsAt;
  const end = next.endsAt + story.duration * 1000;
  const day = Math.floor((start + 180 * 60000) / 86400000);
  const localStart = start + 180 * 60000 - day * 86400000;
  const localEnd = end + 180 * 60000 - day * 86400000;
  if (localStart < 8 * 3600000 || localEnd > 22 * 3600000) return null;
  if (timerAt !== undefined && end > timerAt) return null;
  const slot = activeSlot(p.lib.slots, start);
  if (!slot || slot.priority !== 0 || !['morning', 'day', 'evening'].includes(slot.folderId)) return null;
  const edge = nextSlotChange(p.lib.slots, start);
  if (edge && end > edge.at) return null;
  if (p.lib.cinema.some(c => start < Date.parse(c.endsAt) && end > Date.parse(c.startsAt))) return null;
  if (start - (p.lastPlayed.get(story.id) ?? 0) < 72 * 3600000) return null;
  for (const candidate of p.lib.stories.values()) {
    if (start - (p.lastPlayed.get(candidate.id) ?? 0) < 2 * 3600000) return null;
  }
  return { trackId: story.id, startsAt: start, endsAt: start + story.duration * 1000, kind: 'jingle', slotTitle: next.slotTitle };
}

function planOne(p: Planner, at: number): Planned | null {
  const pick = pickAt(p, at)
  if (!pick) return null
  note(p, pick.track.id, at, pick.kind)
  return { trackId: pick.track.id, startsAt: at, endsAt: at + pick.track.duration * 1000, kind: pick.kind, slotTitle: pick.slot?.title ?? '' }
}

function insertPlanned(env: Env, rows: Planned[]): D1PreparedStatement[] {
  return rows.map((r) =>
    env.DB.prepare('insert into program (track_id, starts_at, ends_at, kind, slot_title, timer_at) values (?, ?, ?, ?, ?, ?)').bind(
      r.trackId,
      new Date(r.startsAt).toISOString(),
      new Date(r.endsAt).toISOString(),
      r.kind,
      r.slotTitle,
      r.timerAt === undefined ? null : new Date(r.timerAt).toISOString(),
    ),
  )
}

// ---------- timers: a track at an exact time ----------

interface Occurrence {
  at: number
  trackId: string
  duration: number
}

/** Timer moments in (from, to] that no planned item answers yet, soonest first. */
async function pendingTimers(env: Env, from: number, to: number): Promise<Occurrence[]> {
  const [timers, placed] = await env.DB.batch([
    env.DB.prepare(
      'select tm.track_id, tm.fire_at, tm.minute, t.duration_seconds from track_timers tm join tracks t on t.id = tm.track_id where t.is_enabled = 1',
    ),
    // bounded by starts_at (indexed): the timer column alone meant reading the whole week of air
    env.DB.prepare('select track_id, timer_at from program where starts_at > ? and timer_at is not null and timer_at > ?').bind(
      new Date(from - 2 * 86_400_000).toISOString(),
      new Date(from - 86_400_000).toISOString(),
    ),
  ])
  const done = new Set((placed.results as { track_id: string; timer_at: string }[]).map((r) => `${r.track_id}|${Date.parse(r.timer_at)}`))
  const offset = STATION_UTC_OFFSET_MIN * 60_000
  const dayStart = Math.floor((from + offset) / 86_400_000) * 86_400_000 - offset
  const out: Occurrence[] = []
  for (const r of timers.results as { track_id: string; fire_at: string | null; minute: number | null; duration_seconds: number }[]) {
    const moments = r.fire_at ? [Date.parse(r.fire_at)] : [0, 1, 2].map((d) => dayStart + d * 86_400_000 + (r.minute ?? 0) * 60_000)
    for (const at of moments) {
      if (at > from && at <= to && !done.has(`${r.track_id}|${at}`)) out.push({ at, trackId: r.track_id, duration: Math.max(1, r.duration_seconds) })
    }
  }
  return out.sort((a, b) => a.at - b.at)
}

/** A planned item that is not a timer: something to put back on the timeline in this order. */
interface Preset {
  trackId: string
  kind: PlayKind
  slotTitle: string
}

/**
 * Keeps the timeline planned about an hour ahead. Cheap when there is nothing
 * to do (one indexed row). Tracks follow each other back to back; if the
 * timeline ran dry (first run, or the VPS was on air for a while) it restarts
 * from now. `preset` items go on first, in order, before the rotation picks.
 *
 * A timer is exact: the track before it is chosen to end as close to the
 * moment as possible and its tail is cut there.
 */
// ---------- one planner at a time ----------
// The cron, a skip, a folder change and a delete can all re-plan at once.
// Two planners working from the same old picture each append their own
// tracks: a jingle twice in a row, a hit back after ten minutes. A short
// lock in settings lets only one plan at a time.
const LOCK_KEY = 'plan_lock'
const LOCK_TTL_MS = 25_000
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function acquirePlanLock(env: Env, waitMs: number): Promise<string | null> {
  const token = crypto.randomUUID()
  const deadline = Date.now() + waitMs
  for (;;) {
    const now = Date.now()
    await env.DB.prepare("insert or ignore into settings (key, value) values (?, '0|')").bind(LOCK_KEY).run()
    const res = await env.DB.prepare(
      "update settings set value = ? where key = ? and cast(substr(value, 1, instr(value, '|') - 1) as integer) < ?",
    )
      .bind(`${now + LOCK_TTL_MS}|${token}`, LOCK_KEY, now)
      .run()
    if (res.meta.changes > 0) return token
    if (Date.now() >= deadline) return null
    await sleep(250)
  }
}

async function releasePlanLock(env: Env, token: string): Promise<void> {
  await env.DB.prepare("update settings set value = '0|' where key = ? and value like ?").bind(LOCK_KEY, `%|${token}`).run()
}

/** Runs fn as the only planner. Background top-ups give way; admin actions wait their turn. */
async function withPlanLock(env: Env, waitMs: number, fn: () => Promise<void>): Promise<void> {
  const token = await acquirePlanLock(env, waitMs)
  if (!token && waitMs === 0) return
  try {
    await fn()
  } finally {
    if (token) await releasePlanLock(env, token)
  }
}

/** Keeps about an hour of air planned. Safe to call from anywhere: it takes the planner lock. */
export async function planAhead(env: Env, now: number, force = false, preset: Preset[] = []): Promise<void> {
  await withPlanLock(env, force ? 8000 : 0, () => planAheadLocked(env, now, force, preset))
}

async function planAheadLocked(env: Env, now: number, force = false, preset: Preset[] = []): Promise<void> {
  const tailRow = await env.DB.prepare('select ends_at from program order by starts_at desc limit 1').first<{ ends_at: string }>()
  const tail = tailRow ? Date.parse(tailRow.ends_at) : 0
  if (!force && tail > now + REPLAN_LEFT_MS) return

  const planner = await loadPlanner(env, now)
  const horizon = now + PLAN_AHEAD_MS
  const timers = await pendingTimers(env, now, horizon)
  const before: D1PreparedStatement[] = []
  let cursor = tail > now ? tail : now
  // A timer inside what is already planned (it was just created): cut the air there.
  if (timers.length > 0 && timers[0].at < cursor) {
    const iso = new Date(timers[0].at).toISOString()
    before.push(env.DB.prepare('delete from program where starts_at >= ?').bind(iso))
    before.push(env.DB.prepare('update program set ends_at = ? where starts_at < ? and ends_at > ?').bind(iso, iso, iso))
    cursor = timers[0].at
  }

  const queue = [...preset]
  const rows: Planned[] = []
  while (rows.length < 90 && (cursor < horizon || queue.length > 0)) {
    const timer = timers[0]
    if (timer && cursor >= timer.at - 500) {
      timers.shift()
      note(planner, timer.trackId, cursor, 'timer')
      rows.push({ trackId: timer.trackId, startsAt: cursor, endsAt: cursor + timer.duration * 1000, kind: 'timer', slotTitle: '', timerAt: timer.at })
      cursor += timer.duration * 1000
      continue
    }
    let next: Planned | null = null
    const fixed = queue.shift()
    if (fixed) {
      const duration = planner.lib.durations.get(fixed.trackId)
      if (!duration) continue // deleted or switched off meanwhile
      note(planner, fixed.trackId, cursor, fixed.kind)
      next = { trackId: fixed.trackId, startsAt: cursor, endsAt: cursor + duration * 1000, kind: fixed.kind, slotTitle: fixed.slotTitle }
    } else {
      const pick = pickAt(planner, cursor)
      if (!pick) break
      let track = pick.track
      let kind = pick.kind
      const room = timer ? (timer.at - cursor) / 1000 : null
      if (timer && room !== null && room < 20) {
        // Too short for anything but a scrap of a track: go straight to the timer.
        cursor = timer.at
        continue
      }
      if (room !== null && kind !== 'jingle' && (track.duration > room + 15 || (track.duration < room && room - track.duration < 45))) {
        // The pick would be cut by the timer, or leave a gap too short for a
        // track: prefer the one that overruns the moment the least, among
        // those that rested at least six hours.
        const fit = poolFor(pick.slot, planner.lib.tracks, planner.lib.folders)
          .filter((t) => t.duration >= room && cursor - (planner.lastPlayed.get(t.id) ?? 0) > 6 * 3600_000)
          .sort((a, b) => a.duration - b.duration)[0]
        if (fit) {
          track = fit
          kind = 'track'
        }
      }
      next = { trackId: track.id, startsAt: cursor, endsAt: cursor + track.duration * 1000, kind, slotTitle: pick.slot?.title ?? '' }
    }
    if (!fixed) {
      const story = storyBefore(planner, next, timer?.at)
      if (story) {
        rows.push(story)
        note(planner, story.trackId, story.startsAt, story.kind)
        next.startsAt = story.endsAt
        next.endsAt += story.endsAt - story.startsAt
      }
      note(planner, next.trackId, next.startsAt, next.kind)
    }
    if (timer && next.endsAt > timer.at) next.endsAt = timer.at
    rows.push(next)
    cursor = next.endsAt
  }
  if (rows.length === 0 && before.length === 0) return
  await env.DB.batch([
    ...before,
    ...insertPlanned(env, rows),
    env.DB.prepare('delete from program where starts_at < ?').bind(new Date(now - KEEP_MS).toISOString()),
    // One-off timers that have had their moment.
    env.DB.prepare('delete from track_timers where fire_at is not null and fire_at < ?').bind(new Date(now - 3600_000).toISOString()),
  ])
}

// ---------- changing what is already planned ----------

export interface UpcomingItem extends Preset {
  id: number
  startsAt: string
}

/** Everything planned after the current track, in order (timers included). */
export async function listUpcoming(env: Env, now: number, limit = 200): Promise<UpcomingItem[]> {
  const { results } = await env.DB.prepare('select id, track_id, starts_at, kind, slot_title from program where starts_at > ? order by starts_at limit ?')
    .bind(new Date(now).toISOString(), limit)
    .all<{ id: number; track_id: string; starts_at: string; kind: string; slot_title: string }>()
  return results.map((r) => ({ id: r.id, trackId: r.track_id, startsAt: r.starts_at, kind: r.kind as PlayKind, slotTitle: r.slot_title }))
}

/**
 * Lays the future out again: what was planned (minus timers, which find their
 * own place), optionally edited, then the rotation. Tracks that were deleted
 * or switched off drop out on the way.
 */
async function rebuild(env: Env, now: number, edit: (list: UpcomingItem[]) => Preset[] = (list) => list): Promise<void> {
  await withPlanLock(env, 8000, async () => {
    const upcoming = await listUpcoming(env, now)
    const presets = edit(upcoming).filter((p) => p.kind !== 'timer')
    await env.DB.prepare('delete from program where starts_at > ?').bind(new Date(now).toISOString()).run()
    await planAheadLocked(env, now, true, presets)
  })
}

/** Ends the current track now (admin "next track" without the VPS). */
export async function skipCurrent(env: Env, now: number): Promise<void> {
  const iso = new Date(now).toISOString()
  await withPlanLock(env, 8000, async () => {
    const upcoming = await listUpcoming(env, now)
    await env.DB.batch([
      env.DB.prepare('delete from program where starts_at > ?').bind(iso),
      env.DB.prepare('update program set ends_at = ? where starts_at <= ? and ends_at > ?').bind(iso, iso, iso),
    ])
    await planAheadLocked(env, now, true, upcoming.filter((p) => p.kind !== 'timer'))
  })
}

/** Puts a track at place `position` (1 = right after the current one) in what plays next. */
export async function queueAt(env: Env, now: number, trackId: string, position: number): Promise<void> {
  await rebuild(env, now, (list) => {
    const at = Math.min(Math.max(1, Math.trunc(position) || 1), list.length + 1) - 1
    const next: Preset[] = [...list]
    next.splice(at, 0, { trackId, kind: 'queued', slotTitle: '' })
    return next
  })
}

export async function removeUpcoming(env: Env, now: number, itemId: number): Promise<void> {
  await rebuild(env, now, (list) => list.filter((it) => it.id !== itemId))
}

/**
 * The track on air was deleted or switched off: its play ends now, so the
 * timeline never points at a file that is gone (listeners would be left on
 * the last track they had, and the grid would show nothing). True if it cut.
 */
export async function cutDeadCurrent(env: Env, now: number): Promise<boolean> {
  const iso = new Date(now).toISOString()
  const row = await env.DB.prepare(
    `select p.id, t.id as tid, t.is_enabled from program p left join tracks t on t.id = p.track_id
     where p.starts_at > ? and p.starts_at <= ? and p.ends_at > ? order by p.starts_at desc limit 1`,
  )
    .bind(new Date(now - 6 * 3600_000).toISOString(), iso, iso)
    .first<{ id: number; tid: string | null; is_enabled: number | null }>()
  if (!row || (row.tid && row.is_enabled)) return false
  await env.DB.prepare('update program set ends_at = ? where id = ?').bind(iso, row.id).run()
  return true
}

/** Re-lays the future after the library, the folders or the timers changed. */
export async function replanFuture(env: Env, now: number): Promise<void> {
  await cutDeadCurrent(env, now)
  await rebuild(env, now)
}

export interface ProgramItem {
  id: number
  startsAt: string
  endsAt: string
  kind: PlayKind
  isNew: boolean
  track: { id: string; title: string; artist: string; filePath: string; durationSeconds: number }
}

export interface ProgramView {
  now: string
  vpsUp: boolean
  /** Cloudflare tunnel address of the broadcast server, for listeners who cannot reach it directly. */
  tunnel: string | null
  slot: { title: string; label: string; endsAt: string | null } | null
  nextSlot: { title: string; startsAt: string; show?: boolean } | null
  accent: string | null
  /** Film screenings on air soon or right now (radio goes quiet, the film plays in the cover). */
  cinema: CinemaSession[]
  items: ProgramItem[]
}

export interface CinemaSession {
  title: string
  subtitle: string
  startsAt: string
  endsAt: string
  vk: { oid: string; id: string }
}

function parseCinema(raw: string | null | undefined, now: number): CinemaSession[] {
  try {
    const list = JSON.parse(raw ?? '[]') as { title: string; subtitle?: string; at: string; duration: number; vk: { oid: string; id: string } }[]
    return list
      .map((c) => {
        const start = Date.parse(c.at)
        return { title: c.title, subtitle: c.subtitle ?? '', startsAt: new Date(start).toISOString(), endsAt: new Date(start + c.duration * 1000).toISOString(), vk: c.vk }
      })
      .filter((c) => Date.parse(c.endsAt) > now && Date.parse(c.startsAt) < now + 2 * 86_400_000)
  } catch {
    return []
  }
}

type ItemRow = {
  id: number
  track_id: string
  starts_at: string
  ends_at: string
  kind: string
  title: string
  artist: string
  file_path: string
  duration_seconds: number
  created_at: string
  /** A copy of the track with a voice intro over its opening (public/intro), if one was made. */
  intro_path?: string | null
}

/** Every third airing of a track that has a voice intro plays the intro copy, so facts come up now and then, never back to back. */
function airedFile(r: ItemRow): string {
  return r.intro_path && r.id > 0 && r.id % 3 === 0 ? r.intro_path : r.file_path
}

async function loadItems(env: Env, now: number): Promise<ItemRow[]> {
  const { results } = await env.DB.prepare(
    `select p.id, p.track_id, p.starts_at, p.ends_at, p.kind, t.title, t.artist, t.file_path, t.duration_seconds, t.created_at, t.intro_path
     from program p join tracks t on t.id = p.track_id
     where p.starts_at > ? and p.ends_at > ? and t.is_enabled = 1 order by p.starts_at limit 6`,
  )
    // starts_at is indexed: only the last few hours are looked at, not the whole week
    .bind(new Date(now - 6 * 3600_000).toISOString(), new Date(now).toISOString())
    .all<ItemRow>()
  return results
}

export async function isVpsUp(env: Env): Promise<boolean> {
  const row = await env.DB.prepare("select value from settings where key = 'vps_up'").first<{ value: string }>()
  return row?.value === '1'
}

/** What the app needs: the current and next few tracks with their times, and the grid. */
/** What listeners see instead of the day parts' folder names. {DAY} is today's weekday in English (Moscow). */
export const DEFAULT_AIR_NAMES: Record<string, string> = {
  morning: 'GOOD MORNING',
  day: '{DAY} SELECT',
  evening: 'PRIME TIME',
  night: 'NIGHT SHIFT',
}
const WEEKDAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY']

export function parseAirNames(raw: string | null | undefined): Record<string, string> {
  try {
    const saved = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    const names = { ...DEFAULT_AIR_NAMES }
    for (const key of Object.keys(names)) {
      const v = saved[key]
      if (typeof v === 'string' && v.trim()) names[key] = v.trim().slice(0, 40)
    }
    return names
  } catch {
    return { ...DEFAULT_AIR_NAMES }
  }
}

export function airLabel(slot: { folderId: string; title: string }, names: Record<string, string>, now: number): string {
  const template = names[slot.folderId]
  if (!template) return slot.title
  const weekday = WEEKDAYS[new Date(now + 3 * 3600_000).getUTCDay()]
  return template.replace(/\{DAY\}/gi, weekday)
}

/** Small deterministic random generator (mulberry32). */
function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * The air when the database refuses to save a plan (for example the account's
 * daily write limit is used up): the same rotation, worked out in memory from
 * a fixed starting point and a fixed seed, so every listener who asks gets the
 * very same timeline and the radio keeps playing in sync. Nothing is written.
 */
export async function emergencyItems(env: Env, now: number): Promise<ItemRow[]> {
  const tailRow = await env.DB.prepare('select ends_at from program order by starts_at desc limit 1').first<{ ends_at: string }>()
  const tail = tailRow ? Date.parse(tailRow.ends_at) : 0
  const SIX_H = 6 * 3600_000
  // start where the saved plan ends; if that is long ago, at the last 6-hour mark
  const anchor = tail > now - SIX_H && tail <= now + 60_000 ? tail : Math.floor(now / SIX_H) * SIX_H
  const planner = await loadPlanner(env, anchor)
  planner.rng = seeded(Math.floor(anchor / 1000))
  const rows: Planned[] = []
  let cursor = anchor
  while (cursor < now + 3600_000 && rows.length < 400) {
    const next = planOne(planner, cursor)
    if (!next) break
    rows.push(next)
    cursor = next.endsAt
  }
  const ahead = rows.filter((r) => r.endsAt > now).slice(0, 6)
  if (ahead.length === 0) return []
  const ids = [...new Set(ahead.map((r) => r.trackId))]
  const { results } = await env.DB.prepare(
    `select id, title, artist, file_path, duration_seconds, created_at from tracks where id in (${ids.map(() => '?').join(',')})`,
  )
    .bind(...ids)
    .all<{ id: string; title: string; artist: string; file_path: string; duration_seconds: number; created_at: string }>()
  const byId = new Map(results.map((t) => [t.id, t]))
  return ahead.flatMap((r) => {
    const t = byId.get(r.trackId)
    if (!t) return []
    return [
      {
        id: -Math.floor(r.startsAt / 1000), // stable, never collides with saved rows
        track_id: r.trackId,
        starts_at: new Date(r.startsAt).toISOString(),
        ends_at: new Date(r.endsAt).toISOString(),
        kind: r.kind,
        title: t.title,
        artist: t.artist,
        file_path: t.file_path,
        duration_seconds: t.duration_seconds,
        created_at: t.created_at,
      } as ItemRow,
    ]
  })
}

export async function programView(env: Env, now: number): Promise<ProgramView> {
  let items = await loadItems(env, now)
  if (items.length === 0 || Date.parse(items[0].starts_at) > now + 5000) {
    try {
      await planAhead(env, now, items.length === 0)
      items = await loadItems(env, now)
    } catch {
      // the plan could not be saved: keep the air going from memory
    }
    if (items.length === 0 || Date.parse(items[0].starts_at) > now + 5000) items = await emergencyItems(env, now)
  }
  const [slotsRes, showsRes, vps, tunnelRow] = await Promise.all([ // tunnelRow: the air_names setting
    env.DB.prepare('select id, folder_id, title, days, start_minute, end_minute, priority from schedule_slots').all<SlotRow>(),
    // Which show folders have anything in them (an empty show doesn't air).
    env.DB.prepare(
      "select f.id from folders f where f.kind = 'show' and exists (select 1 from folder_tracks ft join tracks t on t.id = ft.track_id where ft.folder_id = f.id and t.is_enabled = 1)",
    ).all<{ id: string }>(),
    isVpsUp(env),
    env.DB.prepare(
      "select (select value from settings where key = 'air_names') as value, (select value from settings where key = 'accent_color') as accent, (select value from settings where key = 'cinema_sessions') as cinema",
    ).first<{ value: string | null; accent: string | null; cinema: string | null }>(),
  ])
  const slots = slotsRes.results.map(toSlot)
  const filled = new Set(showsRes.results.map((r) => r.id))
  const usable = (s: RSlot) => !s.folderId.startsWith('show-') || filled.has(s.folderId)
  const slot = activeSlot(slots, now, usable)
  const change = nextSlotChange(slots, now, usable)
  return {
    now: new Date(now).toISOString(),
    vpsUp: vps,
    tunnel: null,
    accent: tunnelRow?.accent ?? null,
    cinema: parseCinema(tunnelRow?.cinema, now),
    slot: slot ? { title: slot.title, label: airLabel(slot, parseAirNames(tunnelRow?.value ?? undefined), now), endsAt: change ? new Date(change.at).toISOString() : null } : null,
    nextSlot: change?.slot ? { title: change.slot.title, startsAt: new Date(change.at).toISOString(), show: change.slot.folderId.startsWith('show-') } : null,
    items: items.map((r) => ({
      id: r.id,
      startsAt: r.starts_at,
      endsAt: r.ends_at,
      kind: r.kind as PlayKind,
      isNew: now - (Date.parse(r.created_at) || 0) < NEW_FOR_MS && r.kind !== 'jingle',
      track: { id: r.track_id, title: r.title, artist: r.artist, filePath: airedFile(r), durationSeconds: r.duration_seconds },
    })),
  }
}

/** The track on the planned timeline right now (the air while the VPS is down). */
export async function programNow(env: Env, now: number): Promise<{ trackId: string; artist: string; title: string; kind: string; startedAt: string } | null> {
  const iso = new Date(now).toISOString()
  const row = await env.DB.prepare(
    `select p.track_id, p.starts_at, p.kind, t.title, t.artist from program p join tracks t on t.id = p.track_id
     where p.starts_at > ? and p.starts_at <= ? and p.ends_at > ? order by p.starts_at desc limit 1`,
  )
    .bind(new Date(now - 6 * 3600_000).toISOString(), iso, iso)
    .first<{ track_id: string; starts_at: string; kind: string; title: string; artist: string }>()
  return row ? { trackId: row.track_id, artist: row.artist, title: row.title, kind: row.kind, startedAt: row.starts_at } : null
}

/** Stream title in the same shape Liquidsoap reports it. */
export function airTitle(artist: string, title: string): string {
  return artist && artist !== 'Unknown Artist' ? `${artist} - ${title}` : title
}

// ---------- VPS on air: feed Liquidsoap's queue with the same picks ----------

export function trackUri(env: Env, t: { title: string; artist: string; filePath: string }): string {
  // Same annotate format as sync-playlist.sh, so the stream title looks the same.
  const esc = (s: string) => s.replace(/[\r\n]+/g, ' ').replace(/"/g, '\\"')
  const artist = t.artist === 'Unknown Artist' ? '' : t.artist
  return `annotate:title="${esc(t.title)}",artist="${esc(artist)}":${env.R2_PUBLIC_BASE}/${t.filePath}`
}

/**
 * While the VPS is streaming, Liquidsoap would just loop its playlist file.
 * Keeping a couple of our picks in its "play next" queue makes it follow the
 * rotation instead; the playlist stays as its safety net.
 */
export async function feedVpsQueue(
  env: Env,
  now: number,
  queueLength: number,
  push: (uri: string) => Promise<unknown>,
): Promise<void> {
  const need = VPS_QUEUE_TARGET - queueLength
  if (need <= 0) return
  const planner = await loadPlanner(env, now)
  const tailRow = await env.DB.prepare('select ends_at from program order by starts_at desc limit 1').first<{ ends_at: string }>()
  let cursor = Math.max(now, tailRow ? Date.parse(tailRow.ends_at) : 0)
  const byId = new Map(planner.lib.tracks.map((t) => [t.id, t]))
  // Timers can't be exact on the VPS (Liquidsoap finishes its track first):
  // a due one simply goes to the front of what we feed.
  for (const timer of await pendingTimers(env, now - 120_000, now + 180_000)) {
    const row = await env.DB.prepare('select title, artist, file_path from tracks where id = ?').bind(timer.trackId).first<{ title: string; artist: string; file_path: string }>()
    if (!row) continue
    await push(trackUri(env, { title: row.title, artist: row.artist, filePath: row.file_path }))
    await env.DB.batch(insertPlanned(env, [{ trackId: timer.trackId, startsAt: cursor, endsAt: cursor + timer.duration * 1000, kind: 'timer', slotTitle: '', timerAt: timer.at }]))
    cursor += timer.duration * 1000
  }
  for (let i = 0; i < need; i++) {
    const next = planOne(planner, cursor)
    if (!next) return
    const t = byId.get(next.trackId)!
    await push(trackUri(env, { title: t.title, artist: t.artist, filePath: planner.lib.filePaths.get(t.id)! }))
    await env.DB.batch(insertPlanned(env, [next]))
    cursor = next.endsAt
  }
}
