"""Photos, and finding your child in a big photo library. Originals are never moved or changed.
  python find_child.py refs    learn their face, by age, from the video folder
  python find_child.py scan    check every photo and video in the library folder (resumable)
  python find_child.py copy    copy the matches into the photo / video folders
  python find_child.py index   add whatever is in the photo folder to the app
"""
import datetime as dt, json, os, shutil, subprocess, sys, threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import cv2
import numpy as np
from PIL import Image, ImageOps
from pillow_heif import register_heif_opener
from analyze import frame_score, probe

register_heif_opener()
ROOT = Path(__file__).parent
CFG = json.loads((ROOT / 'config.json').read_text())
VIDEOS = Path(CFG['videoDir'])
LIBRARY = Path(CFG.get('libraryDir') or VIDEOS)
PHOTOS = Path(CFG.get('photoDir') or Path.home() / 'Pictures' / 'Little Reel Photos')
BIRTH = dt.datetime.fromisoformat(CFG['birthDate']).timestamp()
REFS, SCAN = ROOT / 'cache' / 'refs.npz', ROOT / 'cache' / 'scan.json'
PHOTO_INDEX = ROOT / 'data' / 'photos.json'
THUMBS = ROOT / 'cache' / 'photo_thumbs'
IMAGE_EXT, VIDEO_EXT = {'.heic', '.jpg', '.jpeg'}, {'.mov', '.mp4'}
THRESHOLD = float(CFG.get('faceThreshold', 0.42))  # SFace's own "same person" line is 0.363
MONTH = 30.44 * 86400
local = threading.local()


def read_json(p, default):
    return json.loads(p.read_text(encoding='utf-8')) if p.exists() else default


def write_json(p, data):
    p.parent.mkdir(exist_ok=True)
    tmp = p.with_suffix('.tmp')
    tmp.write_text(json.dumps(data), encoding='utf-8')
    os.replace(tmp, p)


def faces_in(bgr):
    """[(embedding, face width)] for each reasonably sized face."""
    if not hasattr(local, 'det'):
        local.fd = cv2.FaceDetectorYN.create(str(ROOT / 'models' / 'yunet.onnx'), '', (320, 320), 0.8)
        local.rec = cv2.FaceRecognizerSF.create(str(ROOT / 'models' / 'sface.onnx'), '')
        local.det = True
    h, w = bgr.shape[:2]
    local.fd.setInputSize((w, h))
    _, found = local.fd.detect(bgr)
    out = []
    for f in (found if found is not None else []):
        if f[2] >= 45:
            e = local.rec.feature(local.rec.alignCrop(bgr, f)).flatten()
            out.append((e / np.linalg.norm(e), float(f[2]), f[:4].astype(int)))
    return out


def open_image(path):
    img = Image.open(path)
    exif = img.getexif()
    taken = exif.get_ifd(0x8769).get(36867) or exif.get(306)
    try:
        taken = dt.datetime.strptime(str(taken)[:19], '%Y:%m:%d %H:%M:%S').timestamp()
    except ValueError:
        taken = None
    return ImageOps.exif_transpose(img).convert('RGB'), taken


def to_bgr(img, size=1280):
    small = img.copy()
    small.thumbnail((size, size))
    return cv2.cvtColor(np.array(small), cv2.COLOR_RGB2BGR)


def video_info(path):
    out = subprocess.run(['ffprobe', '-v', 'error', '-print_format', 'json', '-show_format', str(path)],
                         capture_output=True, check=True, timeout=900).stdout
    fmt = json.loads(out)['format']
    tags = fmt.get('tags', {})
    raw = tags.get('com.apple.quicktime.creationdate') or tags.get('creation_time')
    try:
        taken = dt.datetime.fromisoformat(raw.replace('Z', '+00:00')).timestamp() if raw else None
    except ValueError:
        taken = None
    return float(fmt['duration']), taken


def video_frames(path, duration, count):
    w, h, _, _ = probe(path)
    k = min(1, 960 / max(w, h))
    sw, sh = int(w * k) // 2 * 2, int(h * k) // 2 * 2
    for i in range(count):
        raw = subprocess.run(['ffmpeg', '-v', 'error', '-ss', f'{duration * (i + 0.5) / count:.2f}', '-i', str(path),
                              '-frames:v', '1', '-vf', f'scale={sw}:{sh}', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-'],
                             capture_output=True, timeout=300).stdout
        if len(raw) == sw * sh * 3:
            yield np.frombuffer(raw, np.uint8).reshape(sh, sw, 3)


# ---------- references ----------
def refs():
    """Her videos also contain family, so in each 3-month band keep only the most frequent face."""
    bands = {}
    for path in VIDEOS.iterdir():
        if path.suffix.lower() not in VIDEO_EXT:
            continue
        try:
            taken = video_info(path)[1]
        except Exception:
            continue
        if taken and taken >= BIRTH:
            bands.setdefault(int((taken - BIRTH) / (3 * MONTH)), []).append(path.name)
    embs, ages, sheet = [], [], []
    with ThreadPoolExecutor(6) as pool:
        for band, names in sorted(bands.items()):
            names = sorted(names)[::max(1, len(names) // 30)][:30]

            def faces_of(name):
                out = []
                try:
                    dur, _ = video_info(VIDEOS / name)
                    for fr in video_frames(VIDEOS / name, dur, 3):
                        for e, width, (x, y, w, h) in faces_in(fr):
                            if width >= 70:
                                crop = fr[max(0, y):y + h, max(0, x):x + w]
                                if crop.size:
                                    out.append((e, cv2.resize(crop, (96, 96))))
                except Exception as ex:
                    print('skipped', name, ex, file=sys.stderr)
                return out

            found = [f for per in pool.map(faces_of, names) for f in per]
            if len(found) < 5:
                continue
            m = np.array([f[0] for f in found])
            sims = m @ m.T
            centre = int((sims > 0.4).sum(1).argmax())
            keep = [i for i in np.argsort(-sims[centre]) if sims[centre, i] > 0.4][:40]
            embs += [found[i][0] for i in keep]
            ages += [(band + 0.5) * 3] * len(keep)
            sheet.append(np.hstack([found[i][1] for i in keep[:12]] + [np.zeros((96, 96, 3), np.uint8)] * max(0, 12 - len(keep))))
            print(f'age {band * 3}-{band * 3 + 3} months: {len(keep)} reference faces of {len(found)}', flush=True)
    if not embs:
        raise SystemExit('Not enough dated videos with a clear face to learn from. Add some original phone videos first.')
    REFS.parent.mkdir(exist_ok=True)
    np.savez(REFS, embs=np.array(embs), ages=np.array(ages))
    cv2.imwrite(str(ROOT / 'cache' / 'refs.jpg'), np.vstack(sheet))


def similarity(emb, taken, ref):
    """Mean of the 5 closest references, preferring those from a similar age."""
    embs, ages = ref
    if taken:
        near = np.abs(ages - (taken - BIRTH) / MONTH) <= 6
        if near.sum() >= 10:
            embs = embs[near]
    return float(np.sort(embs @ emb)[-5:].mean())


# ---------- scan ----------
def scan_one(path, ref):
    if path.suffix.lower() in IMAGE_EXT:
        img, taken = open_image(path)
        if taken and taken < BIRTH:
            return {'kind': 'photo', 'sim': 0, 'taken': taken}
        bgr = to_bgr(img)
        best = max((similarity(e, taken, ref) for e, _, _ in faces_in(bgr)), default=0)
        small = to_bgr(img, 480)
        quality, _ = frame_score(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY), small, None)
        return {'kind': 'photo', 'sim': round(best, 3), 'taken': taken, 'quality': round(float(quality) * 100, 1)}
    dur, taken = video_info(path)
    # under 4s is almost always the moving part of a Live Photo
    if dur < 4 or (taken and taken < BIRTH):
        return {'kind': 'video', 'sim': 0, 'taken': taken, 'duration': dur}
    count = int(min(16, max(4, dur / 3)))
    per_frame = sorted((max((similarity(e, taken, ref) for e, _, _ in faces_in(f)), default=0)
                        for f in video_frames(path, dur, count)), reverse=True)
    # she has to be recognised in at least two frames
    return {'kind': 'video', 'sim': round(per_frame[1] if len(per_frame) > 1 else 0, 3), 'taken': taken, 'duration': dur}


def scan():
    data = np.load(REFS)
    ref = (data['embs'], data['ages'])
    done = read_json(SCAN, {})
    files = [p for p in LIBRARY.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXT | VIDEO_EXT]
    todo = [p for p in files if done.get(p.name, {}).get('size') != p.stat().st_size]
    # files still only in iCloud download slowly, so they go last and cannot hold up the rest
    cloud = lambda p: bool(getattr(p.stat(), 'st_file_attributes', 0) & 0x400000)
    groups = [('on this PC', [p for p in todo if not cloud(p)], 8), ('in iCloud only', [p for p in todo if cloud(p)], 3)]
    for label, group, workers in groups:
        print(f'{len(group)} files {label}', flush=True)
        with ThreadPoolExecutor(workers) as pool:
            jobs = {pool.submit(scan_one, p, ref): p for p in group}
            for i, job in enumerate(as_completed(jobs), 1):
                p = jobs[job]
                try:
                    done[p.name] = {'size': p.stat().st_size, **job.result()}
                except Exception as e:
                    print(f'skipped {p.name}: {e}', file=sys.stderr, flush=True)
                if i % (100 if workers > 3 else 10) == 0 or i == len(group):
                    write_json(SCAN, done)
                    print(f'{i}/{len(group)}', flush=True)


# ---------- copy ----------
def free_name(folder, name):
    out, n = folder / name, 2
    while out.exists():
        out, n = folder / f'{Path(name).stem} ({n}){Path(name).suffix}', n + 1
    return out


def copy():
    done = read_json(SCAN, {})
    index = read_json(PHOTO_INDEX, {})
    rejected = set(read_json(ROOT / 'data' / 'rejected.json', []))
    have_sizes = {p.stat().st_size for p in VIDEOS.iterdir() if p.is_file()}
    have_sources = {v['source'] for v in index.values()}
    PHOTOS.mkdir(parents=True, exist_ok=True)
    THUMBS.mkdir(exist_ok=True)
    photos = videos = 0
    for name, r in sorted(done.items()):
        src = LIBRARY / name
        if r['sim'] < THRESHOLD or not src.exists() or name in rejected:
            continue
        if shutil.disk_usage(PHOTOS).free < r['size'] + 10e9:
            print('Stopping: less than 10 GB free', file=sys.stderr)
            break
        try:
            if r['kind'] == 'video':
                if r['size'] in have_sizes:
                    continue
                shutil.copy2(src, free_name(VIDEOS, name))
                have_sizes.add(r['size'])
                videos += 1
                continue
            if name in have_sources:
                continue
            img, taken = open_image(src)
            heic = src.suffix.lower() == '.heic'  # browsers cannot show HEIC
            out = free_name(PHOTOS, src.stem + '.jpg' if heic else name)
            if heic:
                exif = img.getexif()
                img.save(out, quality=92, exif=exif.tobytes())
            else:
                shutil.copy2(src, out)
            stamp = taken or src.stat().st_mtime
            os.utime(out, (stamp, stamp))
            thumb = img.copy()
            thumb.thumbnail((600, 600))
            thumb.save(THUMBS / (out.name + '.jpg'), quality=80)
            index[out.name] = {'source': name, 'date': stamp * 1000, 'dated': bool(taken), 'quality': r.get('quality', 0), 'sim': r['sim']}
            photos += 1
            if photos % 100 == 0:
                write_json(PHOTO_INDEX, index)
                print(f'{photos} photos copied', flush=True)
        except Exception as e:
            print(f'skipped {name}: {e}', file=sys.stderr, flush=True)
    write_json(PHOTO_INDEX, index)
    print(f'Copied {photos} photos and {videos} videos', flush=True)


def index_folder():
    """Thumbnails, dates and quality scores for photos you put in the photo folder yourself."""
    index = read_json(PHOTO_INDEX, {})
    rejected = set(read_json(ROOT / 'data' / 'rejected.json', []))
    view = ROOT / 'cache' / 'photo_view'
    for d in (PHOTOS, THUMBS, view):
        d.mkdir(parents=True, exist_ok=True)
    added = 0
    for p in sorted(PHOTOS.iterdir()):
        if not p.is_file() or p.suffix.lower() not in IMAGE_EXT | {'.png'} or p.name in index or p.name in rejected:
            continue
        try:
            img, taken = open_image(p)
            if p.suffix.lower() == '.heic':
                img.save(view / (p.name + '.jpg'), quality=92)
            small = to_bgr(img, 480)
            quality, _ = frame_score(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY), small, None)
            img.thumbnail((600, 600))
            img.save(THUMBS / (p.name + '.jpg'), quality=80)
            index[p.name] = {'source': p.name, 'date': (taken or p.stat().st_mtime) * 1000, 'dated': bool(taken),
                             'quality': round(float(quality) * 100, 1)}
            added += 1
        except Exception as e:
            print(f'skipped {p.name}: {e}', file=sys.stderr)
    write_json(PHOTO_INDEX, index)
    print(f'{added} photos added')


if __name__ == '__main__':
    cv2.setNumThreads(1)
    {'refs': refs, 'scan': scan, 'copy': copy, 'index': index_folder}[sys.argv[1]]()
