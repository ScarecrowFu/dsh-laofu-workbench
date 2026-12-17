import os
import subprocess
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageEnhance, ImageOps

ROOT = Path(__file__).resolve().parent
OUT_FULL = ROOT / 'assets/models/full'
OUT_BUST = ROOT / 'assets/models/bust'
MIMO = ROOT / 'assets/models/source/mimo'
MASK_DIR = Path(os.environ.get('ARENA_MASK_DIR', '/tmp/arena-masks'))
MASK_DIR.mkdir(parents=True, exist_ok=True)
SWIFT = ROOT / 'build-character-mask.swift'
SRC = Path(os.environ.get(
    'AI_VIDEOS_CHARACTERS',
    '/Users/alanfu/Documents/projects/ai-videos/series/mv/library/characters',
))

CHARACTERS = [
    'claude', 'deepseek', 'doubao', 'gemini', 'glm', 'gpt', 'grok', 'jev',
    'kimi', 'llama', 'minimax', 'mistral', 'perplexity', 'qwen', 'seed', 'wenxin', 'mimo',
]


def source_file(key, variant):
    if key == 'mimo':
        return MIMO / f'{variant}.jpg'
    return SRC / key / f'{variant}.png'


def mask_for(source):
    mask = MASK_DIR / f'{source.parent.name}-{source.stem}.png'
    if not mask.exists():
        subprocess.run(['swift', str(SWIFT), str(source), str(mask)], check=True, stdout=subprocess.DEVNULL)
    return mask


def cutout(source):
    image = cv2.imread(str(source), cv2.IMREAD_COLOR)
    if image is None:
        raise RuntimeError(f'cannot read {source}')
    h, w = image.shape[:2]
    raw = cv2.imread(str(mask_for(source)), cv2.IMREAD_GRAYSCALE)
    if raw is None:
        raise RuntimeError(f'cannot read mask for {source}')
    vision = cv2.resize(raw, (w, h), interpolation=cv2.INTER_LINEAR)
    init = np.full((h, w), cv2.GC_PR_BGD, np.uint8)
    border = max(2, int(min(h, w) * 0.02))
    init[:border, :] = cv2.GC_BGD
    init[-border:, :] = cv2.GC_BGD
    init[:, :border] = cv2.GC_BGD
    init[:, -border:] = cv2.GC_BGD
    init[vision > 220] = cv2.GC_FGD
    init[(vision > 40) & (vision <= 220)] = cv2.GC_PR_FGD
    bg = cv2.dilate((vision < 10).astype(np.uint8), np.ones((9, 9), np.uint8))
    init[bg.astype(bool)] = cv2.GC_PR_BGD
    bgd = np.zeros((1, 65), np.float64)
    fgd = np.zeros((1, 65), np.float64)
    cv2.grabCut(image, init, None, bgd, fgd, 8, cv2.GC_INIT_WITH_MASK)
    alpha = np.where((init == cv2.GC_FGD) | (init == cv2.GC_PR_FGD), 255, 0).astype(np.uint8)
    alpha = cv2.GaussianBlur(alpha, (0, 0), 0.9)
    alpha[alpha < 8] = 0
    alpha[alpha > 245] = 255
    rgba = cv2.cvtColor(image, cv2.COLOR_BGR2RGBA)
    rgba[:, :, 3] = alpha
    return Image.fromarray(rgba, 'RGBA')


def save_webp(image, path):
    image.save(path, 'WEBP', quality=82, method=6, exact=True)


def full_variant(image):
    bbox = image.getchannel('A').getbbox()
    if not bbox:
        return image.resize((320, 480), Image.LANCZOS)
    pad_x = max(2, int((bbox[2] - bbox[0]) * 0.015))
    pad_y = max(2, int((bbox[3] - bbox[1]) * 0.015))
    crop = image.crop((max(0, bbox[0] - pad_x), max(0, bbox[1] - pad_y),
                       min(image.width, bbox[2] + pad_x), min(image.height, bbox[3] + pad_y)))
    crop.thumbnail((320, 480), Image.LANCZOS)
    canvas = Image.new('RGBA', (320, 480), (0, 0, 0, 0))
    canvas.alpha_composite(crop, ((320 - crop.width) // 2, (480 - crop.height) // 2))
    return canvas


def bust_variant(image):
    return image.crop((0, 0, image.width, image.width)).resize((320, 320), Image.LANCZOS)


def dead_of(image):
    rgb = Image.merge('RGB', image.split()[:3])
    gray = ImageOps.grayscale(rgb)
    tinted = ImageOps.colorize(gray, black=(6, 10, 16), white=(152, 170, 190))
    out = Image.merge('RGBA', (*tinted.split(), image.getchannel('A')))
    return ImageEnhance.Brightness(out).enhance(0.82)


def process(key, source, index):
    image = cutout(source)
    suffix = '' if index == 0 else f'-{index + 1}'
    full = full_variant(image)
    save_webp(full, OUT_FULL / f'{key}{suffix}.webp')
    save_webp(dead_of(full), OUT_FULL / f'{key}{suffix}-dead.webp')
    save_webp(bust_variant(image), OUT_BUST / f'{key}{suffix}.webp')


def main():
    OUT_FULL.mkdir(parents=True, exist_ok=True)
    OUT_BUST.mkdir(parents=True, exist_ok=True)
    for path in list(OUT_FULL.glob('*.webp')) + list(OUT_BUST.glob('*.webp')):
        path.unlink()
    for key in CHARACTERS:
        for index, variant in enumerate(('look', 'face34', 'face')):
            process(key, source_file(key, variant), index)
        print('done', key, flush=True)
    # 未知模型的兜底形象复用 Seed；如需独立 generic，替换这三张源图即可。
    for index, variant in enumerate(('look', 'face34', 'face')):
        process('generic', source_file('seed', variant), index)
    print('done generic', flush=True)


if __name__ == '__main__':
    main()