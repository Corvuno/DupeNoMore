"""Fetch real public videos for the clip proof: old films from the Internet Archive and
modern ones: a TV show that is in the same studio every week, and NASA footage. Anything
shorter than a minute is left out."""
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
        good = [f for f in files if f['name'].endswith('.mp4') and 0 < int(f['size']) < MOST and float(f.get('length', 0)) >= 60]
        f = min(good, key=lambda f: int(f['size']))
        return f'https://archive.org/download/{doc}/' + urllib.parse.quote(f['name'])
    except Exception:
        return None


def collection(name, want, prefix):
    docs = [d['identifier'] for d in ask('https://archive.org/advancedsearch.php', q=f'collection:{name} AND mediatype:movies', fl='identifier',
                                         rows=want * 2, sort='downloads desc', output='json')['response']['docs']]
    with cf.ThreadPoolExecutor(6) as pool:
        urls = [u for u in pool.map(film, docs) if u][:want]
        ok = sum(pool.map(lambda a: save(a[1], f'{prefix}_{a[0]:03d}.mp4'), enumerate(urls)))
    print(ok, name)


collection('prelinger', films, 'film')
collection('computerchronicles', modern // 2, 'modern_studio')
collection('nasa', modern - modern // 2, 'modern_nasa')
