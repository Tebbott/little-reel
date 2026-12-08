"""Renders a highlight reel from a job file written by server.js:  python montage.py job.json"""
import json, shutil, subprocess, sys
from pathlib import Path
from analyze import probe

ROOT = Path(__file__).parent
FPS, CLIP, TRANS = 30, 6.0, 0.8
TF = int(TRANS * FPS)
WIPES = ['fade', 'fade', 'smoothleft', 'fade', 'circleopen', 'fade', 'smoothup']
HDR = ('zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,'
       'zscale=t=bt709:m=bt709:r=tv,format=yuv420p,')


def run(args, cwd):
    r = subprocess.run(['ffmpeg', '-v', 'error', '-y', *args], cwd=cwd, capture_output=True, text=True, errors='replace')
    if r.returncode:
        raise RuntimeError(r.stderr[-800:])


def encoder(tmp):
    nv = ['-c:v', 'h264_nvenc', '-preset', 'p5', '-cq', '20', '-b:v', '0']
    try:
        run(['-f', 'lavfi', '-i', 'color=s=640x360:d=0.2', *nv, '-f', 'null', '-'], tmp)
        return nv
    except RuntimeError:
        return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19']


def is_hdr(path):
    out = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=color_transfer',
                          '-of', 'csv=p=0', path], capture_output=True, text=True).stdout
    return 'arib-std-b67' in out or 'smpte2084' in out


def segment(i, clip, tmp, enc):
    """One normalised 1080p clip with captions. Returns its length in frames."""
    _, _, dur, has_audio = probe(clip['path'])
    frames = int(min(CLIP, dur) * FPS)
    if frames < 3 * TF:
        return 0
    length = frames / FPS
    start = max(0.0, min(clip['start'], dur - length))
    vf = (f"[0:v]{HDR if is_hdr(clip['path']) else ''}split[a][b];"
          "[a]scale=480:270:force_original_aspect_ratio=increase,crop=480:270,gblur=sigma=10,eq=brightness=-0.12,scale=1920:1080[bg];"
          "[b]scale=1920:1080:force_original_aspect_ratio=decrease:force_divisible_by=2[fg];"
          f"[bg][fg]overlay=(W-w)/2:(H-h)/2,fps={FPS},tpad=stop_mode=clone:stop_duration=1,setsar=1")
    for key, size, y in (('title', 88, '(h-th)/2'), ('caption', 46, 'h-th-80'), ('credit', 26, 'h-th-28')):
        if clip.get(key):
            (tmp / f'{key}{i}.txt').write_text(clip[key], encoding='utf-8')
            show = ":enable='lt(t,3.5)'" if key == 'title' else ''
            vf += (f",drawtext=fontfile=font.ttf:textfile={key}{i}.txt:expansion=none:fontsize={size}:fontcolor=white:"
                   f"shadowcolor=black@0.7:shadowx=2:shadowy=2:x=(w-tw)/2:y={y}{show}")
    vf += ',format=yuv420p[v]'
    inputs = ['-ss', f'{start:.3f}', '-i', clip['path']]
    if has_audio:
        af = '[0:a]loudnorm=I=-18:TP=-2,aresample=48000,aformat=channel_layouts=stereo,apad[au]'
    else:
        inputs += ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo']
        af = '[1:a]anull[au]'
    run([*inputs, '-filter_complex', f'{vf};{af}', '-map', '[v]', '-map', '[au]', '-frames:v', str(frames),
         '-t', f'{length:.4f}', *enc, '-c:a', 'pcm_s16le', f'seg{i}.mov'], tmp)
    return frames


def main(job_file):
    job = json.loads(Path(job_file).read_text(encoding='utf-8'))
    tmp = ROOT / 'cache' / 'reel_tmp'
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True)
    fonts = ['C:/Windows/Fonts/georgia.ttf', '/System/Library/Fonts/Supplemental/Georgia.ttf',
             '/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf']
    shutil.copy(next(f for f in fonts if Path(f).exists()), tmp / 'font.ttf')
    enc = encoder(tmp)
    clips = job['clips']
    segs = []  # (index, frames, month)
    for i, clip in enumerate(clips):
        try:
            n = segment(i, clip, tmp, enc)
            if n:
                segs.append((i, n, clip.get('month')))
        except Exception as e:
            print(f"skipped {clip['path']}: {e}", file=sys.stderr, flush=True)
        print(f'PROGRESS {int((i + 1) / len(clips) * 75)}', flush=True)
    if not segs:
        raise SystemExit('No usable clips')

    pieces, total = [], 0
    common = [*enc, '-pix_fmt', 'yuv420p', '-c:a', 'pcm_s16le']
    for k, (i, n, month) in enumerate(segs):
        head = TF if k else 0
        body = n - head - (TF if k < len(segs) - 1 else 0)
        run(['-ss', f'{head / FPS:.4f}', '-i', f'seg{i}.mov', '-frames:v', str(body), '-t', f'{body / FPS:.4f}',
             *common, f'body{k}.mov'], tmp)
        pieces.append(f'body{k}.mov')
        total += body
        if k < len(segs) - 1:
            j, _, next_month = segs[k + 1]
            wipe = 'fadeblack' if month != next_month else WIPES[k % len(WIPES)]
            run(['-ss', f'{(n - TF) / FPS:.4f}', '-i', f'seg{i}.mov', '-t', str(TRANS), '-i', f'seg{j}.mov',
                 '-filter_complex', f'[0:v]settb=AVTB,fps={FPS}[a];[1:v]settb=AVTB,fps={FPS}[b];'
                 f'[a][b]xfade=transition={wipe}:duration={TRANS}:offset=0,format=yuv420p[v];[0:a][1:a]acrossfade=d={TRANS}[au]',
                 '-map', '[v]', '-map', '[au]', '-frames:v', str(TF), '-t', str(TRANS), *common, f'trans{k}.mov'], tmp)
            pieces.append(f'trans{k}.mov')
            total += TF
        print(f'PROGRESS {75 + int((k + 1) / len(segs) * 15)}', flush=True)

    (tmp / 'list.txt').write_text(''.join(f"file '{p}'\n" for p in pieces))
    seconds = total / FPS
    fade = f'afade=t=out:st={max(0, seconds - 3):.2f}:d=3'
    args = ['-f', 'concat', '-safe', '0', '-i', 'list.txt']
    if job.get('music'):
        args += ['-stream_loop', '-1', '-i', job['music']]
        # music drops under voices and giggles, then comes back up
        graph = ('[1:a]aresample=48000,aformat=channel_layouts=stereo,volume=0.5[m];[0:a]asplit[orig][key];'
                 '[m][key]sidechaincompress=threshold=0.04:ratio=5:attack=100:release=900[duck];'
                 f'[orig][duck]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95,{fade}[au]')
    else:
        graph = f'[0:a]{fade}[au]'
    run([*args, '-filter_complex', graph, '-map', '0:v', '-map', '[au]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
         '-t', f'{seconds:.3f}', '-movflags', '+faststart', 'final.mp4'], tmp)
    out = Path(job['out'])
    out.parent.mkdir(exist_ok=True)
    shutil.move(tmp / 'final.mp4', out)
    shutil.rmtree(tmp, ignore_errors=True)
    print('PROGRESS 100', flush=True)


if __name__ == '__main__':
    main(sys.argv[1])
