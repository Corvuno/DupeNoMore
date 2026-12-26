"""Make versions of public pictures of which it is known how good each one is.

python3 versions.py <out> <repo> <round> [ai]. Another round takes other pictures; ai adds
enlargements by AI, which takes long. Writes <picture>~<version>.<ext> and truth.csv with, per file,
how close it is to the original (PSNR in dB at the original's size; blank for enlargements by AI).
"""
import glob, io, json, os, random, sys, time, urllib.request, zipfile
import numpy as np
from PIL import Image, ImageFilter, ImageOps
import pyarrow.parquet as pq

out, repo, turn, withais = sys.argv[1], sys.argv[2], int(sys.argv[3]), 'ai' in sys.argv[4:]
os.makedirs(out, exist_ok=True)
random.seed(5 + turn)
Image.MAX_IMAGE_PIXELS = None


def get(url, to):
    if not os.path.exists(to):
        with urllib.request.urlopen(url) as r, open(to, 'wb') as f:
            while part := r.read(1 << 22):
                f.write(part)
    return to


sources = []
with zipfile.ZipFile(get('http://data.vision.ee.ethz.ch/cvl/DIV2K/DIV2K_valid_HR.zip', '/tmp/div.zip')) as z:
    for n in sorted(x for x in z.namelist() if x.endswith('.png')):
        sources.append(('div' + os.path.basename(n)[:4], Image.open(io.BytesIO(z.read(n))).convert('RGB')))
url = json.load(urllib.request.urlopen('https://huggingface.co/api/datasets/huggan/wikiart/parquet/default/train'))[3 + turn]
for batch in pq.ParquetFile(get(url, '/tmp/art.parquet')).iter_batches(batch_size=70, columns=['image']):
    for k, row in enumerate(batch.to_pylist()):
        sources.append((f'art{k:04d}', Image.open(io.BytesIO(row['image']['bytes'])).convert('RGB')))
    break
with zipfile.ZipFile(get('http://images.cocodataset.org/zips/val2017.zip', '/tmp/val.zip')) as z:
    for n in sorted(x for x in z.namelist() if x.endswith('.jpg'))[90 * turn:90 * turn + 90]:
        sources.append(('coco' + os.path.basename(n)[-8:-4], Image.open(io.BytesIO(z.read(n))).convert('RGB')))
for n in sorted(glob.glob(repo + '/tests/fixtures/genneration/images/*')):
    sources.append((f'draw{len(sources):04d}', Image.open(n).convert('RGB')))
print(len(sources), 'pictures')

if withais:
    import torch
    from spandrel import ModelLoader
    base = 'https://github.com/xinntao/Real-ESRGAN/releases/download/'
    load = lambda url, to: ModelLoader().load_from_file(get(base + url, to)).eval()
    small = load('v0.2.5.0/realesr-general-x4v3.pth', '/tmp/small.pth')
    large = load('v0.1.0/RealESRGAN_x4plus.pth', '/tmp/large.pth')
    drawn = load('v0.2.5.0/realesr-animevideov3.pth', '/tmp/drawn.pth')


def ai(img, net):
    with torch.inference_mode():
        t = torch.from_numpy(np.asarray(img)).permute(2, 0, 1)[None].float() / 255
        return Image.fromarray((net(t)[0].clamp(0, 1).permute(1, 2, 0).numpy() * 255).round().astype('uint8'))


def sized(img, f, how=Image.LANCZOS):
    return img.resize((max(16, round(img.width * f)), max(16, round(img.height * f))), how)


def through(img, fmt, **kw):
    b = io.BytesIO(); img.save(b, fmt, **kw); b.seek(0)
    return Image.open(b).convert('RGB')


truth = open(out + '/truth.csv', 'w')
began, spent, big = time.time(), 0, 0
for k, (name, img) in enumerate(sources):
    withai = withais and k % 3 == 0
    side = random.choice([360, 480, 560]) if withai else random.choice([640, 1000, 1500, 2040])
    if max(img.size) > side:
        img = sized(img, side / max(img.size))
    if random.random() < 0.5:                  # many originals were saved as JPEG once
        img = through(img, 'JPEG', quality=random.choice([88, 92, 95]))
    half = sized(img, 0.5)
    v = {
        'orig': (img, 'png', {}), 'jpg97': (img, 'jpg', dict(quality=97, subsampling=0)), 'jpg90': (img, 'jpg', dict(quality=90)), 'jpg75': (img, 'jpg', dict(quality=75)),
        'jpg50': (img, 'jpg', dict(quality=50)), 'jpg25': (img, 'jpg', dict(quality=25)),
        'webp75': (img, 'webp', dict(quality=75)), 'webp40': (img, 'webp', dict(quality=40)),
        'png25': (through(img, 'JPEG', quality=25), 'png', {}), 'again': (through(img, 'JPEG', quality=50), 'jpg', dict(quality=97)),
        'half': (half, 'jpg', dict(quality=92)), 'twothird': (sized(img, 0.67), 'jpg', dict(quality=92)), 'third': (sized(img, 0.33), 'jpg', dict(quality=90)),
        'soft': (half.resize(img.size, Image.BICUBIC), 'jpg', dict(quality=95)), 'blur': (img.filter(ImageFilter.GaussianBlur(1)), 'jpg', dict(quality=95)),
        'up15': (sized(img, 1.5), 'jpg', dict(quality=92)), 'up2': (sized(img, 2), 'jpg', dict(quality=92)),
        'up2sharp': (sized(img, 2, Image.BICUBIC).filter(ImageFilter.UnsharpMask(2, 100, 2)), 'jpg', dict(quality=90)), 'up2png': (sized(img, 2, Image.BICUBIC), 'png', {}),
        'halfup4': (sized(half, 4), 'jpg', dict(quality=92)),
    }
    if withai:
        net = drawn if name.startswith('draw') else small
        t = time.time()
        four = ai(img, net)
        v['ai4'] = (four, 'jpg', dict(quality=95)); v['ai2'] = (sized(four, 0.5), 'png', {})
        v['aihalf'] = (sized(ai(half, net), 0.5), 'png', {})
        if k % 12 == 0 and not name.startswith('draw'):
            v['ai4large'] = (ai(img, large), 'jpg', dict(quality=95))
        spent += time.time() - t
    # Things a copy can lose or gain that say nothing about its fineness: how close it is, is set by hand
    w, h = img.size
    v['crop10'] = (img.crop((round(w * .05), round(h * .05), round(w * .95), round(h * .95))), 'jpg', dict(quality=95))
    v['crop30'] = (img.crop((0, round(h * .1), round(w * .7), round(h * .8))), 'png', {})
    v['border'] = (ImageOps.expand(through(img, 'JPEG', quality=90), 40, '#fff'), 'jpg', dict(quality=90))
    v['grey'] = (img.convert('L').convert('RGB'), 'jpg', dict(quality=95))
    byhand = {'crop10': 28, 'crop30': 20, 'border': 38, 'grey': 20}
    ref = np.asarray(img).astype(np.float32)
    for kind, (im, ext, kw) in v.items():
        im.save(f'{out}/{name}~{kind}.{ext}', {'jpg': 'JPEG', 'png': 'PNG', 'webp': 'WEBP'}[ext], **kw)
        if kind.startswith('ai'):
            db = ''
        elif kind in byhand:
            db = str(byhand[kind])
        else:
            back = Image.open(f'{out}/{name}~{kind}.{ext}').convert('RGB')
            if back.size != img.size:
                back = back.resize(img.size, Image.LANCZOS)
            err = ((np.asarray(back).astype(np.float32) - ref) ** 2).mean()
            db = '99' if err < 1e-6 else f'{10 * np.log10(65025 / err):.1f}'
        truth.write(f'{name}~{kind}.{ext},{db}\n')
print(f'made in {time.time() - began:.0f}s, AI {spent:.0f}s')
