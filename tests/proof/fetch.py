"""Fetch the public pictures for the matching proof: COCO photos and WikiArt paintings."""
import io, json, os, sys, urllib.request, zipfile
import pyarrow.parquet as pq

out, photos, paintings = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
os.makedirs(out, exist_ok=True)


def fetch(url, to):
    with urllib.request.urlopen(url) as r, open(to, 'wb') as f:
        while part := r.read(1 << 22):
            f.write(part)


fetch('http://images.cocodataset.org/zips/test2017.zip', '/tmp/photos.zip')
with zipfile.ZipFile('/tmp/photos.zip') as z:
    names = sorted(n for n in z.namelist() if n.endswith('.jpg'))[:photos]
    for n in names:
        with open(f'{out}/photo_{os.path.basename(n)}', 'wb') as f:
            f.write(z.read(n))
os.remove('/tmp/photos.zip')
print(len(names), 'photos')

api = 'https://huggingface.co/api/datasets/huggan/wikiart/parquet/default/train'
urls = json.load(urllib.request.urlopen(api))
count = 0
for url in urls:
    if count >= paintings:
        break
    fetch(url, '/tmp/art.parquet')
    for batch in pq.ParquetFile('/tmp/art.parquet').iter_batches(batch_size=50, columns=['image']):
        for row in batch.to_pylist():
            if count < paintings:
                with open(f'{out}/art_{count:05d}.jpg', 'wb') as f:
                    f.write(row['image']['bytes'])
                count += 1
print(count, 'paintings')
