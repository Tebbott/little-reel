"""Scores every video (faces, framing, sharpness, light, movement, sound) -> cache/analysis.json.
Re-running only looks at new or changed files.   python analyze.py"""
import json, os, subprocess, sys, threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import cv2
import numpy as np

ROOT = Path(__file__).parent
OUT = ROOT / 'cache' / 'analysis.json'
EXT = {'.mp4', '.m4v', '.mov', '.webm', '.mkv'}
FPS = 2
WINDOW = 6 * FPS
local = threading.local()


def probe(path):
    out = subprocess.run(['ffprobe', '-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', str(path)],
                         capture_output=True, check=True).stdout
    data = json.loads(out)
    v = next(s for s in data['streams'] if s['codec_type'] == 'video')
    rot = next((d.get('rotation', 0) for d in v.get('side_data_list', []) if 'rotation' in d), 0)
    w, h = v['width'], v['height']
    if abs(int(rot)) % 180 == 90:
        w, h = h, w
    return w, h, float(data['format']['duration']), any(s['codec_type'] == 'audio' for s in data['streams'])


def frame_score(gray, bgr, prev):
    h, w = gray.shape
    if not hasattr(local, 'det'):
        local.det = cv2.FaceDetectorYN.create(str(ROOT / 'models' / 'yunet.onnx'), '', (w, h), 0.7)
    local.det.setInputSize((w, h))
    _, faces = local.det.detect(bgr)
    face = framing = 0.0
    region = gray
    if faces is not None:
        x, y, fw, fh = max(faces, key=lambda f: f[2] * f[3])[:4]
        face = min(1.0, (fw * fh) / (w * h) / 0.06)
        cx, cy = (x + fw / 2) / w, (y + fh / 2) / h
        framing = max(0.0, 1 - abs(cx - 0.5) * 1.6 - abs(cy - 0.42) * 1.6)
        if x < 2 or y < 2 or x + fw > w - 2 or y + fh > h - 2:
            framing *= 0.4  # face cut off by the edge
        crop = gray[max(0, int(y)):int(y + fh), max(0, int(x)):int(x + fw)]
        if crop.size:
            region = crop
    sharp = min(1.0, cv2.Laplacian(region, cv2.CV_64F).var() / 150)
    light = max(0.0, 1 - abs(float(gray.mean()) - 118) / 100) * min(1.0, float(gray.std()) / 45)
    motion = 0.0 if prev is None else float(cv2.absdiff(gray, prev).mean())
    # some movement is interesting, a swinging camera is not
    lively = min(1.0, motion / 8) if motion < 25 else max(0.0, 1 - (motion - 25) / 25)
    return 0.3 * face + 0.25 * framing + 0.2 * sharp + 0.15 * light + 0.1 * lively, face > 0


def analyse(path):
    w, h, dur, has_audio = probe(path)
    k = 480 / max(w, h)
    sw, sh = int(w * k) // 2 * 2, int(h * k) // 2 * 2
    proc = subprocess.Popen(['ffmpeg', '-v', 'error', '-hwaccel', 'auto', '-i', str(path), '-an',
                             '-vf', f'fps={FPS},scale={sw}:{sh}', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-'],
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    scores, faces, prev = [], [], None
    while len(buf := proc.stdout.read(sw * sh * 3)) == sw * sh * 3:
        bgr = np.frombuffer(buf, np.uint8).reshape(sh, sw, 3)
        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        s, f = frame_score(gray, bgr, prev)
        scores.append(s)
        faces.append(f)
        prev = gray
    proc.wait()
    if not scores:
        raise ValueError('no frames decoded')
    scores = np.array(scores)
    if has_audio:
        pcm = subprocess.run(['ffmpeg', '-v', 'error', '-i', str(path), '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', '-'],
                             capture_output=True).stdout
        a = np.frombuffer(pcm[:len(pcm) // 2 * 2], np.int16).astype(np.float32) / 32768
        step = 8000 // FPS
        loud = np.array([np.sqrt(np.mean(a[i * step:(i + 1) * step] ** 2)) if i * step < len(a) else 0 for i in range(len(scores))])
        scores = scores * 0.88 + 0.12 * np.clip(loud / 0.1, 0, 1)
    n = min(WINDOW, len(scores))
    means = np.convolve(scores, np.ones(n) / n, 'valid')
    best = int(means.argmax())
    length = 0.35 if dur < 4 else 0.75 if dur < 8 else 1.0
    return {'score': round(float(means[best]) * length * 100, 1), 'start': best / FPS,
            'faces': round(float(np.mean(faces)), 2), 'duration': round(dur, 2)}


def main():
    cfg = json.loads((ROOT / 'config.json').read_text())
    OUT.parent.mkdir(exist_ok=True)
    done = json.loads(OUT.read_text()) if OUT.exists() else {}
    files = [p for p in Path(cfg['videoDir']).iterdir() if p.is_file() and p.suffix.lower() in EXT]
    todo = [p for p in files if done.get(p.name, {}).get('size') != p.stat().st_size]
    print(f'{len(todo)} of {len(files)} videos to analyse', flush=True)

    def save():
        tmp = OUT.with_suffix('.tmp')
        tmp.write_text(json.dumps(done))
        os.replace(tmp, OUT)

    with ThreadPoolExecutor(4) as pool:
        jobs = {pool.submit(analyse, p): p for p in todo}
        for i, job in enumerate(as_completed(jobs), 1):
            p = jobs[job]
            try:
                done[p.name] = {'size': p.stat().st_size, **job.result()}
            except Exception as e:
                print(f'skipped {p.name}: {e}', file=sys.stderr, flush=True)
            if i % 10 == 0 or i == len(todo):
                save()
                print(f'{i}/{len(todo)}', flush=True)


if __name__ == '__main__':
    cv2.setNumThreads(1)
    main()
