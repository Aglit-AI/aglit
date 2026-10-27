#!/usr/bin/env python3
"""Prepare store artwork HTML and copy from audited real captures; no browser driver."""
import argparse
import hashlib
import html
import json
from pathlib import Path
import re
import shutil
import struct


def dimensions(file):
    with file.open('rb') as stream:
        if stream.read(8) == b'\x89PNG\r\n\x1a\n':
            stream.read(8)
            return list(struct.unpack('>II', stream.read(8)))
        stream.seek(0)
        if stream.read(2) != b'\xff\xd8':
            raise ValueError(f'PNG or JPEG capture required: {file}')
        while True:
            if stream.read(1) != b'\xff':
                raise ValueError(f'Invalid JPEG header: {file}')
            marker = stream.read(1)
            while marker == b'\xff':
                marker = stream.read(1)
            size = struct.unpack('>H', stream.read(2))[0]
            if marker[0] in {0xc0, 0xc1, 0xc2}:
                stream.read(1)
                height, width = struct.unpack('>HH', stream.read(4))
                return [width, height]
            stream.seek(size - 2, 1)


def slug(value):
    if not isinstance(value, str) or not re.fullmatch(r'[a-z0-9][a-z0-9-]*', value):
        raise ValueError('Scene and device names must be lowercase slugs')
    return value


def render(scene, capture, source, number, total, footer):
    width, height = capture['canvas']
    scale = capture['exportScale']
    clean = capture['layout'] == 'screen'
    wide = width > height
    pad = round(width * (0.04 if wide else 0.065))
    title_size = min(56, round(width * 0.095))
    compact = height < 750
    header_height = 166 if compact else 254
    copy = html.escape(scene['headline'])
    description = html.escape(scene['description'])
    alt = html.escape(scene['alt'], quote=True)
    body = (f'<main class="clean"><img src="../sources/{source}" alt="{alt}"></main>' if clean else
            f'<main><div class="brand"><span>AGLIT</span><span>{number:02} / {total:02}</span></div>'
            f'<div class="story"><header><h1>{copy}</h1><p>{description}</p></header>'
            f'<figure><img src="../sources/{source}" alt="{alt}"></figure></div>'
            f'<footer>{html.escape(footer)}</footer></main>')
    return f'''<!doctype html><html><head><meta charset="utf-8">
<title>Aglit · {html.escape(scene['id'])} · {html.escape(capture['device'])}</title><style>
*{{box-sizing:border-box}}html,body{{margin:0;background:#fff;color:#111;font-family:Arial,Helvetica,sans-serif;width:{width*scale}px;height:{height*scale}px;overflow:hidden}}
main{{width:{width}px;height:{height}px;transform:scale({scale});transform-origin:top left;padding:{pad}px;display:flex;flex-direction:column}}
.brand{{display:flex;justify-content:space-between;align-items:center;flex:none;font-size:12px;font-weight:700;letter-spacing:3px}}
.brand span:last-child{{font-size:10px;letter-spacing:1px;border:1px solid #ddd;border-radius:24px;padding:6px 9px}}
.story{{flex:1;min-height:0;display:{'grid' if wide else 'flex'};{'grid-template-columns:0.7fr 1.5fr;gap:30px;align-items:center;padding-top:24px' if wide else 'flex-direction:column'}}}
header{{{'padding-right:8px' if wide else f'height:{header_height-30}px;flex:none'}}}
h1{{white-space:pre-line;font-size:{title_size}px;font-weight:700;line-height:1.02;letter-spacing:-1.7px;margin:{18 if compact else 28}px 0 14px}}
p{{font-size:{13 if compact else 16}px;line-height:1.4;color:#444;margin:0}}
figure{{margin:0;flex:1;min-height:0;{'height:100%;' if wide else ''}border:1px solid #ddd;border-radius:18px;overflow:hidden;background:#fff}}
img{{display:block;width:100%;height:100%;object-fit:contain}}
footer{{flex:none;min-height:{35 if compact else 60}px;padding-top:16px;font-size:{9 if compact else 11}px;line-height:1.4;color:#555}}
.clean{{padding:0}}.clean img{{object-fit:contain}}
</style></head><body>{body}</body></html>'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    config = json.loads(args.input.read_text())
    scenes = config['scenes']
    if not scenes:
        raise ValueError('At least one scene is required')
    if len({slug(s['id']) for s in scenes}) != len(scenes):
        raise ValueError('Scene IDs must be unique')
    output = args.out.resolve()
    if output.exists():
        raise ValueError('Use a fresh output directory; existing artifacts are preserved')
    prepared = []
    for scene in scenes:
        for field in ['headline', 'description', 'alt', 'evidence']:
            if not isinstance(scene[field], str) or not scene[field].strip():
                raise ValueError(f'Missing {field} for {scene["id"]}')
        devices = set()
        for capture in scene['captures']:
            device = slug(capture['device'])
            if device in devices:
                raise ValueError(f'Duplicate device in scene: {device}')
            devices.add(device)
            capture.setdefault('layout', 'poster')
            if capture['layout'] not in {'poster', 'screen'}:
                raise ValueError('layout must be poster or screen')
            if capture['captureKind'] not in {'native', 'responsive-ui'}:
                raise ValueError('Record native or responsive-ui capture provenance')
            if device.startswith(('mac', 'windows', 'duo-')) and capture['captureKind'] != 'native':
                raise ValueError(f'{device} requires actual native product capture')
            if device.startswith('windows') and capture['layout'] != 'screen':
                raise ValueError('Windows screenshots use clean screen layout; keep captions separate')
            size = capture['canvas']
            if len(size) != 2 or any(type(n) is not int or n <= 0 for n in size):
                raise ValueError('canvas requires two positive integer design dimensions')
            if type(capture['exportScale']) is not int or not 1 <= capture['exportScale'] <= 4:
                raise ValueError('exportScale must be an integer from 1 to 4')
            source = Path(capture['source']).expanduser()
            if not source.is_absolute():
                source = args.input.resolve().parent / source
            source = source.resolve(strict=True)
            if source.suffix.lower() not in {'.png', '.jpg', '.jpeg'}:
                raise ValueError('Source must be a PNG or JPEG')
            prepared.append((scene, capture, source, dimensions(source)))
    for name in ['sources', 'artwork', 'exports']:
        (output / name).mkdir(parents=True)
    manifest = {'scenes': [{key: scene.get(key, []) if key == 'limitations' else scene[key]
                            for key in ['id', 'headline', 'description', 'alt', 'evidence', 'limitations']}
                           | {'status': 'prepared' if scene['captures'] else 'blocked'} for scene in scenes],
                'assets': [], 'uploaded': False, 'published': False}
    notes = ['# Aglit preview descriptions', '']
    for number, scene in enumerate(scenes, 1):
        notes.extend([f'## {number}. {scene["id"]}', '', scene['headline'].replace('\n', ' '), '',
                      scene['description'], '', f'Alt: {scene["alt"]}', '',
                      f'Proof: {scene["evidence"]}', '',
                      f'Limitations: {"; ".join(scene.get("limitations", [])) or "None recorded; verify before publication."}', ''])
    links = []
    for scene, capture, source, source_size in prepared:
        number = scenes.index(scene) + 1
        stem = f'{capture["device"]}-{number:02}-{scene["id"]}'
        copied = stem + source.suffix.lower()
        shutil.copyfile(source, output / 'sources' / copied)
        file = output / 'artwork' / f'{stem}.html'
        file.write_text(render(scene, capture, copied, number, len(scenes), config.get('footer',
                        'Connect your own AI provider. AI credits are not included.')))
        extension = 'png' if capture['device'].startswith('windows') else 'jpg'
        export = f'exports/{stem}.{extension}'
        manifest['assets'].append({**capture, 'scene': scene['id'], 'originalSource': str(source),
                                  'source': f'sources/{copied}', 'sourcePixels': source_size,
                                  'sourceSha256': hashlib.sha256(source.read_bytes()).hexdigest(),
                                  'expectedPixels': [n*capture['exportScale'] for n in capture['canvas']],
                                  'artwork': str(file.relative_to(output)), 'export': export,
                                  'evidence': scene['evidence'], 'limitations': scene.get('limitations', []),
                                  'captured': False, 'audited': False, 'uploaded': False})
        links.append(f'<figure><img src="../{export}" alt="{html.escape(scene["alt"], quote=True)}"><figcaption>{html.escape(stem)}</figcaption></figure>')
    (output / 'descriptions.md').write_text('\n'.join(notes))
    (output / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    (output / 'artwork' / 'contact-sheet.html').write_text('<!doctype html><meta charset="utf-8"><title>Aglit previews</title><style>body{font-family:Arial;background:#f5f5f5;padding:24px}.grid{display:flex;flex-wrap:wrap;align-items:flex-start;gap:20px}figure{margin:0;width:300px}img{display:block;width:100%;border:1px solid #ddd}figcaption{font-size:12px;padding:8px 0}</style><h1>Aglit preview pack</h1><div class="grid">' + ''.join(links) + '</div>')
    print(json.dumps({'output': str(output), 'artworkPages': len(prepared), 'capturesStillRequired': True}))


if __name__ == '__main__':
    main()
