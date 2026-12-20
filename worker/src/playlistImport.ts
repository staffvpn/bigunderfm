import type { Env } from './env'

export const PLAYLIST_ID = '813c7572-b3e4-30e2-a43c-9efd88976150'
export const PLAYLIST_URL = 'https://music.yandex.ru/playlists/' + PLAYLIST_ID
export const IMPORT_INTERVAL_MS = 72 * 60 * 60 * 1000

export interface DiscoveredTrack {
  id: string
  title: string
  artist: string
  genre?: string
}

// Provider must return a complete, authorized metadata snapshot.
// Audio is intentionally not fetched from the streaming service.
export async function discoverPlaylist(
  env: Env,
  readPlaylist: (url: string) => Promise<DiscoveredTrack[]>,
  now = Date.now(),
): Promise<number> {
  const state = await env.DB.prepare(
    'select last_success_at, last_attempt_at from playlist_import_state where source_id = ?'
  ).bind(PLAYLIST_ID).first<{last_success_at: number | null; last_attempt_at: number | null}>()
  if (state?.last_success_at != null && now - state.last_success_at < IMPORT_INTERVAL_MS) return 0
  if (state?.last_attempt_at != null && now - state.last_attempt_at < 3600000) return 0
  const claim = await env.DB.prepare(
    'insert into playlist_import_state(source_id,last_attempt_at) values (?,?) on conflict(source_id) do update set last_attempt_at=excluded.last_attempt_at where (last_attempt_at is null or last_attempt_at <= ?) and (last_success_at is null or last_success_at <= ?)'
  ).bind(PLAYLIST_ID, now, now - 3600000, now - IMPORT_INTERVAL_MS).run()
  if (!claim.meta.changes) return 0
  const tracks = await readPlaylist(PLAYLIST_URL)
  if (!Array.isArray(tracks) || tracks.some(t => !t || !t.id || !t.title || !t.artist)) throw new Error('Invalid playlist snapshot')
  let added = 0
  for (const t of tracks) {
    const result = await env.DB.prepare(
      'insert or ignore into playlist_import_items(source_id,external_id,title,artist,genre,discovered_at) values (?,?,?,?,?,?)'
    ).bind(PLAYLIST_ID,t.id,t.title,t.artist,t.genre ?? null,now).run()
    added += result.meta.changes ?? 0
  }
  await env.DB.prepare('update playlist_import_state set last_success_at=? where source_id=?').bind(now,PLAYLIST_ID).run()
  return added
}
