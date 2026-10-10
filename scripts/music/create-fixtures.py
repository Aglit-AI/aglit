"""Create an original eight-note score and harmonic tone WAV for explicit acceptance."""
import argparse,pathlib,numpy as np,soundfile as sf
from music21 import stream,note,meter,tempo,instrument
parser=argparse.ArgumentParser();parser.add_argument('output');args=parser.parse_args()
root=pathlib.Path(args.output);root.mkdir(parents=True,exist_ok=True)
s=stream.Score();p=stream.Part();p.append(instrument.Piano());p.append(meter.TimeSignature('4/4'));p.append(tempo.MetronomeMark(number=120))
for n in ['C4','D4','E4','F4','G4','A4','B4','C5']:p.append(note.Note(n,quarterLength=1))
s.append(p);s.write('musicxml',fp=str(root/'fixture.musicxml'))
import re
f=root/'fixture.musicxml';f.write_bytes(re.sub(br'<!DOCTYPE[^>]*>',b'',f.read_bytes()))
sr=22050;audio=[]
for pitch in [60,62,64,65,67,69,71,72]:
 t=np.arange(sr//2)/sr;freq=440*2**((pitch-69)/12);x=sum(np.sin(2*np.pi*freq*k*t)/k for k in range(1,5))*.18;fade=440;x[:fade]*=np.linspace(0,1,fade);x[-fade:]*=np.linspace(1,0,fade);audio.append(x)
sf.write(root/'fixture.wav',np.concatenate(audio),sr)
