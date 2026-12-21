import type { Env } from './env'

export const PLAYLIST_ID = '813c7572-b3e4-30e2-a43c-9efd88976150'
export const PLAYLIST_URL = 'https://music.yandex.ru/playlists/' + PLAYLIST_ID
export const IMPORT_INTERVAL_MS = 72 * 60 * 60 * 1000
const RETRY_MS = 60 * 60 * 1000
const MAX_BYTES = 50 * 1024 * 1024
const MAX_TRACKS = 100
const MAX_AUDIO_PER_RUN = 5

export interface DiscoveredTrack {
  id: string
  title: string
  artist: string
  genre?: string
  // Only a rights-holder-approved, already stored audio object may go on air.
  approvedAudio?: { key: string; duration: number; rights: 'broadcast-approved' }
}

export function parseSnapshot(raw: unknown): DiscoveredTrack[] {
  const snapshot = raw as {playlistId?: unknown; complete?: unknown; tracks?: unknown}
  if (!snapshot || snapshot.playlistId !== PLAYLIST_ID || snapshot.complete !== true ||
      !Array.isArray(snapshot.tracks) || snapshot.tracks.length > MAX_TRACKS) throw new Error('Invalid playlist snapshot')
  const ids = new Set<string>()
  return snapshot.tracks.map((t: any) => {
    if (!t || typeof t.id !== 'string' || !t.id.trim() || t.id.length > 200 ||
        typeof t.title !== 'string' || !t.title.trim() || t.title.length > 300 ||
        typeof t.artist !== 'string' || !t.artist.trim() || t.artist.length > 300 || ids.has(t.id)) {
      throw new Error('Invalid or duplicate track metadata')
    }
    ids.add(t.id)
    return {id: t.id, title: t.title.trim(), artist: t.artist.trim(),
      genre: typeof t.genre === 'string' ? t.genre.slice(0,200) : undefined,
      approvedAudio: t.approvedAudio}
  })
}

export function approvedAudio(t: DiscoveredTrack): boolean {
  const a = t.approvedAudio
  return !!a && a.rights === 'broadcast-approved' && typeof a.key === 'string' &&
    /^playlist-import\/audio\/[a-zA-Z0-9_-]+\.(mp3|wav|m4a)$/i.test(a.key) &&
    Number.isFinite(a.duration) && a.duration > 0 && a.duration <= 14400
}

export function classifyGenre(genre?: string): string | null {
  const g = (genre ?? '').toLowerCase()
  if (/ambient|drone|dark jazz|experimental/.test(g)) return 'night'
  if (/lo.fi|chill|mellow|smooth jazz|soul/.test(g)) return 'morning'
  if (/boom bap|underground|techno|electronic/.test(g)) return 'evening'
  if (/hip.hop|funk|groove|jazz/.test(g)) return 'day'
  return null
}

async function stableUuid(value: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
  hash[6] = (hash[6] & 15) | 80; hash[8] = (hash[8] & 63) | 128
  const hex = Array.from(hash.slice(0,16), b => b.toString(16).padStart(2,'0')).join('')
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-')
}

export async function discoverPlaylist(
  env: Env,
  readPlaylist: (url: string) => Promise<DiscoveredTrack[]>,
  now = Date.now(),
): Promise<number> {
  const claim = await env.DB.prepare(
    'insert into playlist_import_state(source_id,last_attempt_at) values (?,?) on conflict(source_id) do update set last_attempt_at=excluded.last_attempt_at where (last_attempt_at is null or last_attempt_at <= ?) and (last_success_at is null or last_success_at <= ?)'
  ).bind(PLAYLIST_ID, now, now - RETRY_MS, now - IMPORT_INTERVAL_MS).run()
  if (!claim.meta.changes) return 0
  const tracks = parseSnapshot({playlistId: PLAYLIST_ID, complete:true, tracks: await readPlaylist(PLAYLIST_URL)})
  let added = 0
  // Bound D1 work; 15 rows x 6 parameters stays below the 100-parameter limit.
  for (let i=0;i<tracks.length;i+=15) {
    const chunk = tracks.slice(i,i+15)
    const result = await env.DB.prepare(
      'insert or ignore into playlist_import_items(source_id,external_id,title,artist,genre,discovered_at) values '+chunk.map(()=>'(?,?,?,?,?,?)').join(',')
    ).bind(...chunk.flatMap(t=>[PLAYLIST_ID,t.id,t.title,t.artist,t.genre ?? null,now])).run()
    added += result.meta.changes ?? 0
  }
  const pending = new Set((await env.DB.prepare("select external_id from playlist_import_items where source_id=? and status='awaiting_audio'").bind(PLAYLIST_ID).all<{external_id:string}>()).results.map(t=>t.external_id))
  for (const t of tracks.filter(t=>pending.has(t.id)&&approvedAudio(t)).slice(0,MAX_AUDIO_PER_RUN)) {
    await importApproved(env,t,now)
  }
  await env.DB.prepare('update playlist_import_state set last_success_at=? where source_id=?').bind(now,PLAYLIST_ID).run()
  return added
}

export async function importApproved(env: Env,t: DiscoveredTrack,now: number): Promise<boolean> {
  if (!approvedAudio(t)) return false
  const a = t.approvedAudio!
  const item = await env.DB.prepare('select status from playlist_import_items where source_id=? and external_id=?')
    .bind(PLAYLIST_ID,t.id).first<{status:string}>()
  if (item?.status !== 'awaiting_audio') return false
  const media = await env.MEDIA.head(a.key)
  if (!media || media.size <= 0 || media.size > MAX_BYTES ||
      !/^audio\/(mpeg|mp3|wav|x-wav|mp4|x-m4a|m4a)$/i.test(media.httpMetadata?.contentType ?? '')) return false
  const existing = await env.DB.prepare(
    "select id from tracks where file_path=? or (kind='track' and lower(trim(title))=lower(trim(?)) and lower(trim(artist))=lower(trim(?)) and abs(duration_seconds-?)<=2) limit 1")
    .bind(a.key,t.title,t.artist,a.duration).first()
  if (existing) {
    await env.DB.prepare("update playlist_import_items set status='skipped' where source_id=? and external_id=? and status='awaiting_audio'").bind(PLAYLIST_ID,t.id).run()
    return false
  }
  const id = await stableUuid(PLAYLIST_ID+':'+t.id)
  const positionId = await stableUuid(PLAYLIST_ID+':position:'+t.id)
  const moodId = classifyGenre(t.genre)
  const mood = moodId ? await env.DB.prepare("select id from folders where id=? and kind='mood'").bind(moodId).first<{id:string}>() : null
  const pending = "exists(select 1 from playlist_import_items where source_id=? and external_id=? and status='awaiting_audio')"
  const batch = [
    env.DB.prepare("insert or ignore into tracks(id,title,artist,file_path,duration_seconds,file_size_bytes,created_at) select ?,?,?,?,?,?,? where "+pending)
      .bind(id,t.title,t.artist,a.key,a.duration,media.size,new Date(now).toISOString(),PLAYLIST_ID,t.id),
    env.DB.prepare("insert or ignore into playlist_items(id,track_id,position) select ?,?,coalesce((select max(position) from playlist_items),0)+1 where "+pending+" and exists(select 1 from tracks where id=?)")
      .bind(positionId,id,PLAYLIST_ID,t.id,id),
    ...(mood ? [env.DB.prepare("insert or ignore into folder_tracks(folder_id,track_id) select ?,? where "+pending+" and exists(select 1 from tracks where id=?)").bind(mood.id,id,PLAYLIST_ID,t.id,id)] : []),
    env.DB.prepare("update playlist_import_items set status='imported' where source_id=? and external_id=? and status='awaiting_audio' and exists(select 1 from playlist_items where id=? and track_id=?)")
      .bind(PLAYLIST_ID,t.id,positionId,id),
  ]
  const result = await env.DB.batch(batch)
  return (result[0].meta.changes ?? 0) > 0
}

// Opt-in provider: an authorized metadata feed with a full playlist snapshot.
// Never interpret the public Yandex page or streaming audio as a broadcast licence.
export async function runScheduledImport(env: Env, now = Date.now()): Promise<number> {
  if (env.PLAYLIST_IMPORT_ENABLED !== '1' || !env.PLAYLIST_METADATA_URL) return 0
  const endpoint = new URL(env.PLAYLIST_METADATA_URL)
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) throw new Error('Invalid metadata provider URL')
  return discoverPlaylist(env, async () => {
    const res = await fetch(endpoint, {headers: env.PLAYLIST_METADATA_TOKEN ? {Authorization:'Bearer '+env.PLAYLIST_METADATA_TOKEN} : {}, redirect:'error', signal: AbortSignal.timeout(15000)})
    if (!res.ok) throw new Error('Metadata provider HTTP '+res.status)
    return parseSnapshot(await res.json())
  }, now)
}
