# Fresh hip-hop from Audius for the weekly pick: trending this week and month,
# minus beats, remixes and the like; already-aired artists/titles skipped.
import json, re, urllib.request, urllib.parse
API = 'https://api.audius.co/v1'
APP = 'BIGUNDERFM'
SKIP = re.compile(r"type beat|\bbeats?\b|instrumental|prod\.|\bfree\b|for sale|\bloop|sample pack|\bdemo\b|remix|\bedit\b|bootleg|\bflip\b|\bcover\b|\(by |arr\.|sped up|slowed|nightcore", re.I)
def get(path, **q):
    q['app_name'] = APP
    req = urllib.request.Request(f"{API}{path}?{urllib.parse.urlencode(q)}", headers={'User-Agent': 'Mozilla/5.0 (BIGUNDER FM picks)', 'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)['data']
seen, out = set(), []
for time in ('week', 'month', 'allTime'):
    for t in get('/tracks/trending', genre='Hip-Hop/Rap', time=time):
        key = (t['user']['name'].lower(), t['title'].lower())
        if key in seen: continue
        seen.add(key)
        if not t.get('is_streamable') or t.get('stream_conditions'): continue
        if not (100 <= t['duration'] <= 420): continue
        if t.get('favorite_count', 0) < 25 or SKIP.search(t['title']): continue
        out.append({'id': t['id'], 'artist': t['user']['name'], 'handle': t['user']['handle'], 'title': t['title'],
                    'duration': t['duration'], 'favs': t['favorite_count'], 'plays': t['play_count'], 'mood': t.get('mood'),
                    'url': f"https://audius.co{t['permalink']}", 'from': time})
json.dump(out[:40], open('audius_picks.json', 'w'), ensure_ascii=False, indent=1)
print(len(out))
