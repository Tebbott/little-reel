"""Run after adding new videos or photos, then restart the app:  python update.py"""
import json, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).parent
cfg = json.loads((ROOT / 'config.json').read_text(encoding='utf-8'))


def step(label, *args):
    print(f'\n== {label}', flush=True)
    if subprocess.run([sys.executable, *args], cwd=ROOT).returncode:
        print(f'  "{label}" did not finish; carrying on.')


if cfg.get('libraryDir'):
    step('Learning their face', 'find_child.py', 'refs')
    step('Searching your photo library', 'find_child.py', 'scan')
    step('Copying matches', 'find_child.py', 'copy')
step('Adding photos', 'find_child.py', 'index')
step('Scoring videos', 'analyze.py')
