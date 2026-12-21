# BIGUNDER playlist import

Source: https://music.yandex.ru/playlists/813c7572-b3e4-30e2-a43c-9efd88976150

This branch is not deployed. The existing minute cron checks the importer once per hour (minute 17).
A successful metadata snapshot delays the next fetch by 72 hours; failed requests can retry after one hour.
The importer is disabled unless PLAYLIST_IMPORT_ENABLED=1 and PLAYLIST_METADATA_URL is configured.
Apply migration 0015 only in a test database before enabling. The existing Worker production bindings and schedule are unchanged.

The metadata provider must be a trusted HTTPS endpoint returning the **complete** playlist snapshot (at most 100 unique tracks). No undocumented streaming downloads are attempted. Authentication may be set via PLAYLIST_METADATA_TOKEN, a Worker secret. A provider has not been configured or verified yet.

Example format (illustrative data; not a verified Yandex track ID or an uploaded object):
```json
{
  "playlistId": "813c7572-b3e4-30e2-a43c-9efd88976150",
  "complete": true,
  "tracks": [
    {
      "id": "example-track-id",
      "title": "Hermitage 2",
      "artist": "TEESONER",
      "genre": "lo-fi",
      "approvedAudio": {
        "key": "playlist-import/audio/hermitage.mp3",
        "duration": 180,
        "rights": "broadcast-approved"
      }
    }
  ]
}
```

Only include approvedAudio after confirming the station may broadcast the recording and the actual playable audio object is in R2. The public R2 bucket is not a suitable location for private credentials. Metadata without approved audio is queued but never aired.
Existing tracks are not removed when absent from subsequent snapshots. Up to five pending approved tracks per run are attempted; larger approved backlogs wait for a later successful scan. A missing/unapproved file remains pending.
Recognized genre maps to a mood folder; unknown genres remain in all ordinary day parts. Shows are not modified.

After deploying a tested build, an existing admin may send /ymprobe in a private conversation with BIGUNDER. It sends a one-time request for the user's own TEESONER track to @YMDownload_bot, reports Telegram acceptance or rejection and the first response within ten minutes, and never airs that response. Both bots must support Bot-to-Bot communication for direct messages. Other bot messages are ignored. The third-party bot's reply and playlist connectivity are not yet verified.

Manual authorized audio can also be sent via Telegram inline query, independently of this importer.

Run the regression tests locally with Node 24:
```sh
cd worker
node --experimental-strip-types --test tests/playlist-import.mjs
```

Tests use SQLite and mock R2, not production D1/R2 or real third-party Telegram responses. Run the existing Worker typecheck, unit tests and dry-run packaging before deploying. Do not enable the import until both provider metadata and actual authorized audio are verified.
