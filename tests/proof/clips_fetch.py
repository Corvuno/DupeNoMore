"""Fetch real public videos for the clip proof: old films from the Internet Archive and
modern ones from Wikimedia Commons. Films shorter than a minute are left out."""
import concurrent.futures as cf, json, os, sys, urllib.parse, urllib.request

out, films, modern = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
os.makedirs(out, exist_ok=True)
MOST = 150_000_000


def get(url):
    return urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'video-matching-test/1.0'}), timeout=60)


def ask(url, **q):
    with get(url + '?' + urllib.parse.urlencode(q)) as r:
        return json.load(r)


def save(url, name):
    try:
        with get(url) as r, open(f'{out}/{name}.part', 'wb') as f:
            size = 0
            while part := r.read(1 << 20):
                f.write(part)
                size += len(part)
                if size > MOST:
                    raise ValueError('too large')
        os.rename(f'{out}/{name}.part', f'{out}/{name}')
        return True
    except Exception as e:
        if os.path.exists(f'{out}/{name}.part'):
            os.remove(f'{out}/{name}.part')
        print('skipped', name, e)
        return False


def film(doc):
    try:
        files = ask('https://archive.org/metadata/' + doc)['files']
        f = next(f for f in files if f['name'].endswith('_512kb.mp4') and int(f['size']) < MOST and float(f.get('length', 999)) >= 60)
        return f'https://archive.org/download/{doc}/' + urllib.parse.quote(f['name'])
    except Exception:
        return None


def commons(want):
    found, more = [], {}
    while len(found) < want * 1.3:
        r = ask('https://commons.wikimedia.org/w/api.php', action='query', format='json', generator='search', gsrnamespace=6, gsrlimit=50,
                gsrsearch='filetype:video filew:>1000', gsrsort='create_timestamp_desc', prop='videoinfo', viprop='derivatives|size', **more)
        for p in sorted(r.get('query', {}).get('pages', {}).values(), key=lambda p: p['pageid']):
            v = p.get('videoinfo', [{}])[0]
            small = [d for d in v.get('derivatives', []) if d.get('transcodekey', '').startswith(('480p', '360p'))]
            if small and 60 <= v.get('duration', 0) <= 3600:
                found.append(small[0]['src'])
        if 'continue' not in r:
            break
        more = r['continue']
    return found


docs = [d['identifier'] for d in ask('https://archive.org/advancedsearch.php', q='collection:prelinger AND mediatype:movies', fl='identifier',
                                     rows=int(films * 1.6), sort='downloads desc', output='json')['response']['docs']]
with cf.ThreadPoolExecutor(6) as pool:
    urls = [u for u in pool.map(film, docs) if u][:films]
    ok = sum(pool.map(lambda a: save(a[1], f'film_{a[0]:03d}.mp4'), enumerate(urls)))
print(ok, 'films')
urls = commons(modern)[:modern]
with cf.ThreadPoolExecutor(3) as pool:
    ok = sum(pool.map(lambda a: save(a[1], f'modern_{a[0]:03d}.webm'), enumerate(urls)))
print(ok, 'modern videos')
