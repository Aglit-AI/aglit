"""Bounded score adapters, run in a separate environment from the audio editor."""
import base64, json, pathlib, subprocess, sys, zipfile
from defusedxml import ElementTree as ET


def read_xml(path):
    raw=path.read_bytes()
    if b'<!DOCTYPE' in raw.upper() or b'<!ENTITY' in raw.upper():
        # Audiveris/music21 emit a standard external MusicXML declaration. Strip
        # that declaration only for trusted generated output, never imported XML.
        import re
        raw=re.sub(br'<!DOCTYPE[^>]*>',b'',raw)
    root=ET.fromstring(raw)
    if root.tag not in ('score-partwise','score-timewise'): raise ValueError('Expected MusicXML score')
    if any(element.tag.rsplit('}',1)[-1] in ('credit-image','image','include') or any(key.rsplit('}',1)[-1] in ('href','src','source') for key in element.attrib) for element in root.iter()):
        raise ValueError('Score external resources are not supported')
    if len(list(root.iter('note')))>20000: raise ValueError('Score exceeds 20000 notes')
    path.write_bytes(raw)
    return root


def run(payload):
    import music21, verovio
    from reportlab.pdfgen import canvas
    import resvg_py, io
    from PIL import Image
    from reportlab.lib.utils import ImageReader
    from reportlab.lib.pagesizes import A4
    work=pathlib.Path(payload['work']);job=payload['request'];source=pathlib.Path(payload['source']);fmt=payload['format']
    result={'files':[],'formats':[],'labels':[],'requires_score_review':True}
    xml=work/'score.musicxml';midi=work/'score.mid'
    if job['action']=='transcribe_notes':
        if fmt!='wav': raise ValueError('Note transcription requires WAV')
        import soundfile as sf, numpy as np
        audio,sr=sf.read(source,dtype='float32',always_2d=True)
        if not np.isfinite(audio).all() or not 0<len(audio)/sr<=300 or audio.shape[1]>2 or not 8000<=sr<=96000:
            raise ValueError('Audio must be finite mono/stereo, 8–96 kHz and at most five minutes')
        del audio
        from basic_pitch.inference import predict
        _,data,events=predict(source,midi_tempo=job.get('tempo',120))
        data.write(str(midi))
        score=music21.converter.parse(str(midi),quantizePost=True)
        score.write('musicxml',fp=str(xml))
        result.update(note_count=len(events),tempo=job.get('tempo',120),model='Basic Pitch')
    elif job['action']=='transcribe_score':
        if fmt not in ('pdf','png'): raise ValueError('Optical score transcription requires PDF or PNG')
        if fmt=='pdf':
            import pypdf
            doc=pypdf.PdfReader(source)
            if len(doc.pages)>8 or doc.is_encrypted: raise ValueError('Scanned scores must be unencrypted and at most eight pages')
            if any(not (0<float(page.mediabox.width)<=1200 and 0<float(page.mediabox.height)<=1200) for page in doc.pages):
                raise ValueError('Scanned score pages exceed supported dimensions')
        else:
            from PIL import Image
            with Image.open(source) as im:
                if im.width*im.height>25000000: raise ValueError('Score image exceeds 25 megapixels')
        out=work/'omr';out.mkdir()
        subprocess.run([payload['audiveris'],'-batch','-export','-output',str(out),'--',str(source)],check=True,timeout=480)
        outputs=list(out.rglob('*.mxl'))
        if len(outputs)!=1: raise ValueError('Optical transcription did not produce exactly one score')
        with zipfile.ZipFile(outputs[0]) as archive:
            members=[i for i in archive.infolist() if i.filename.endswith('.xml') and not i.filename.startswith('META-INF/')]
            if len(members)!=1 or members[0].file_size>10*1024*1024: raise ValueError('Invalid optical transcription output')
            xml.write_bytes(archive.read(members[0]))
        result['model']='Audiveris'
    else:
        if fmt=='musicxml': xml.write_bytes(source.read_bytes())
        elif fmt=='midi': music21.converter.parse(str(source),quantizePost=True).write('musicxml',fp=str(xml))
        else: raise ValueError('Rendering requires MusicXML or MIDI')
    root=read_xml(xml)
    tk=verovio.toolkit();tk.setOptions({'inputFrom':'musicxml','pageWidth':2100,'pageHeight':2970,'scale':40,'adjustPageHeight':True,'breaks':'auto'})
    if not tk.loadData(xml.read_text(encoding='utf-8')): raise ValueError('Notation renderer rejected score')
    pages=tk.getPageCount()
    if not 1<=pages<=20: raise ValueError('Rendered score must contain at most twenty pages')
    midi.write_bytes(base64.b64decode(tk.renderToMIDI()))
    result['files']=[str(xml),str(midi)];result['formats']=['musicxml','midi'];result['labels']=['editable_score','midi']
    pdf=work/'score.pdf';c=canvas.Canvas(str(pdf))
    for page in range(1,pages+1):
        svg=work/f'page-{page}.svg';svg.write_text(tk.renderToSVG(page),encoding='utf-8')
        png=work/f'page-{page}.png';png.write_bytes(resvg_py.svg_to_bytes(svg_string=svg.read_text(encoding='utf-8'),width=2500,background='white'))
        with Image.open(png) as image:
            width,height=A4;scale=min((width-58)/image.width,(height-58)/image.height)
            c.setPageSize(A4);c.drawImage(ImageReader(image),29,height-29-image.height*scale,width=image.width*scale,height=image.height*scale);c.showPage()
        result['files'].append(str(png));result['formats'].append('png');result['labels'].append(f'page_{page}_image')
        result['files'].append(str(svg));result['formats'].append('svg');result['labels'].append(f'page_{page}')
    c.save();result['files'].append(str(pdf));result['formats'].append('pdf');result['labels'].append('printable_score')
    result.update(pages=pages,note_count=sum(n.find('pitch') is not None for n in root.iter('note')))
    (work/'result.json').write_text(json.dumps(result))

if __name__=='__main__': run(json.loads(pathlib.Path(sys.argv[1]).read_text()))
