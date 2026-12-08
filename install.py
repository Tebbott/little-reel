"""One-off setup: python install.py"""
import json, shutil, subprocess, sys, urllib.request
from pathlib import Path

ROOT = Path(__file__).parent
ZOO = 'https://github.com/opencv/opencv_zoo/raw/main/models/'
MODELS = {'yunet.onnx': ZOO + 'face_detection_yunet/face_detection_yunet_2023mar.onnx',
          'sface.onnx': ZOO + 'face_recognition_sface/face_recognition_sface_2021dec.onnx'}
TRACKS = ['Wholesome', 'Carefree', 'Heartwarming']


def fetch(url, dest):
    if dest.exists():
        return
    print('Downloading', dest.name)
    dest.parent.mkdir(exist_ok=True)
    part = dest.with_suffix('.part')
    urllib.request.urlretrieve(url, part)
    part.replace(dest)


def pick_folder(title, default):
    """A normal folder window; None if there is no desktop to show it on."""
    try:
        from tkinter import Tk, filedialog
        root = Tk()
        root.withdraw()
        root.attributes('-topmost', True)
        chosen = filedialog.askdirectory(title=title, initialdir=default or str(Path.home()), mustexist=True)
        root.destroy()
        return str(Path(chosen)) if chosen else ''
    except Exception:
        return None


def ask(question, default='', folder=False, required=False):
    while folder and sys.stdin.isatty():
        print(f'{question}: choose it in the window that opens{"" if required else " (Cancel to skip)"}.')
        chosen = pick_folder(question, default)
        if chosen is None:
            break  # no window available: type it instead
        if chosen or not required:
            print('  ' + (chosen or 'skipped'))
            return chosen or default
    while True:
        answer = input(f'{question}{f" [{default}]" if default else ""}: ').strip().strip('"\'') or default
        if not answer and not required:
            return ''
        if folder and answer:
            path = Path(answer).expanduser()
            if path.is_dir():
                return str(path)
            print('  That folder does not exist. Try again (you can drag it onto this window).')
        elif answer:
            return answer


def birth_date(default):
    from datetime import date
    while True:
        answer = ask("Child's date of birth (YYYY-MM-DD)", default, required=True)
        try:
            return date.fromisoformat(answer).isoformat()
        except ValueError:
            print('  Please use the form 2023-04-30.')


def main():
    missing = [tool for tool in ('node', 'ffmpeg', 'ffprobe') if not shutil.which(tool)]
    if missing:
        sys.exit(f'Please install {", ".join(missing)} first (see README.md), then run this again.')
    if subprocess.run([sys.executable, '-c', 'import cv2, numpy, PIL, pillow_heif; cv2.FaceDetectorYN'],
                      capture_output=True).returncode:
        print('Installing Python packages (OpenCV, numpy, pillow, pillow-heif)...')
        subprocess.run([sys.executable, '-m', 'pip', 'install', '--quiet', '-r', str(ROOT / 'requirements.txt')], check=True)
    print('\nThe app also needs two face models (about 39 MB, from OpenCV on GitHub).')
    for name, url in MODELS.items():
        fetch(url, ROOT / 'models' / name)
    if ask('Download three music tracks for highlight reels (Kevin MacLeod, CC BY 4.0, 24 MB)? y/n', 'y').lower().startswith('y'):
        for t in TRACKS:
            fetch(f'https://incompetech.com/music/royalty-free/mp3-royaltyfree/{t}.mp3', ROOT / 'music' / f'{t}.mp3')
        (ROOT / 'music' / 'credits.json').write_text(json.dumps(
            {f'{t}.mp3': f'Music: "{t}" by Kevin MacLeod (incompetech.com), CC BY 4.0' for t in TRACKS}, indent=1))

    cfg_file = ROOT / 'config.json'
    cfg = json.loads(cfg_file.read_text(encoding='utf-8')) if cfg_file.exists() else {}
    print('\nNow a few questions.')
    cfg['childName'] = ask("Child's first name", cfg.get('childName', ''), required=True)
    cfg['birthDate'] = birth_date(cfg.get('birthDate', ''))
    cfg['parentName'] = ask('Your name, for the greeting (optional)', cfg.get('parentName', ''))
    cfg['videoDir'] = ask("Folder of your child's videos", cfg.get('videoDir', ''), folder=True, required=True)
    cfg['photoDir'] = ask("Folder of your child's photos (Enter for a new one in Pictures)", cfg.get('photoDir', ''), folder=True) \
        or str(Path.home() / 'Pictures' / f"{cfg['childName']} Photos")
    cfg['libraryDir'] = ask('Optional: your whole photo library, to find your child in it automatically (Enter to skip)',
                            cfg.get('libraryDir', ''), folder=True)
    cfg['python'] = sys.executable
    cfg_file.write_text(json.dumps(cfg, indent=2), encoding='utf-8')
    Path(cfg['photoDir']).mkdir(parents=True, exist_ok=True)

    if ask('\nAnalyse your videos and photos now? It can take a while. y/n', 'y').lower().startswith('y'):
        subprocess.run([sys.executable, str(ROOT / 'update.py')])
    print('\nDone. Start the app with start.bat (Windows) or start.command (Mac).')


if __name__ == '__main__':
    main()
