"""Export a NEW checkpoint with selected vocabulary rows physically removed.

All retained tensor bytes are copied exactly; transformer and vision tensors
are unchanged. Token IDs in tokenizer/config assets must be remapped together.
This saves memory, not proven knowledge erasure or improved reasoning.
"""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import resource
import shutil
import struct
import subprocess
import time


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--base',type=Path,required=True)
    p.add_argument('--tokenizer-audit',type=Path,required=True)
    p.add_argument('--output',type=Path,required=True)
    a=p.parse_args();base=a.base.resolve(strict=True);audit=a.tokenizer_audit.resolve(strict=True);out=a.output.resolve()
    if out.exists() or base in out.parents:raise ValueError('A new output outside the immutable base is required')
    cfg=json.loads((base/'config.json').read_text());old_size=cfg['text_config']['vocab_size']
    mapping={int(k):int(v) for k,v in json.loads((audit/'old-to-new.json').read_text()).items()}
    keep=sorted(mapping);new_size=len(keep)
    if not keep or keep[-1]>=old_size or keep[0]<0 or [mapping[k] for k in keep]!=list(range(new_size)):
        raise ValueError('Invalid ordered token remap')
    validation=json.loads((audit/'validation.json').read_text())
    if not validation.get('mapped_ascii_ids_identical') or not validation.get('unicode_decoding_preserved'):
        raise ValueError('Tokenizer qualification must precede weight export')
    def remap_ids(value):
        if value is None:return None
        if isinstance(value,list):return [remap_ids(x) for x in value]
        if type(value) is not int:raise ValueError('Unexpected token-ID configuration')
        return value if value<0 else mapping[value]
    def config_ids(value):
        if isinstance(value,list):return [config_ids(x) for x in value]
        if not isinstance(value,dict):return value
        result={}
        for key,v in value.items():
            if key=='vocab_size' and v==old_size:result[key]=new_size
            elif key.endswith(('_token_id','_token_ids')) or key in ('image_token_index','video_token_index'):
                result[key]=remap_ids(v)
            elif key=='added_tokens_decoder':result[key]={str(mapping[int(k)]):config_ids(x) for k,x in v.items()}
            else:result[key]=config_ids(v)
        return result
    # Validate all model-level special IDs before creating a large output.
    new_cfg=config_ids(cfg)
    entries={}
    for f in sorted(base.glob('*.safetensors')):
        with f.open('rb') as s:
            n=struct.unpack('<Q',s.read(8))[0]
            if n>32*2**20:raise ValueError('Oversized source header')
            header=json.loads(s.read(n))
        for name,e in header.items():
            if name=='__metadata__':continue
            if name in entries:raise ValueError('Duplicate source tensor')
            entries[name]=dict(e,file=str(f),start=8+n)
    vocabulary={f'{prefix}.{key}' for prefix in ['language_model.model.embed_tokens','language_model.lm_head'] for key in ['weight','scales','biases']}
    if not vocabulary<=entries.keys() or any(entries[k]['shape'][0]!=old_size for k in vocabulary):
        raise ValueError('Expected the original untied Qwen vocabulary matrices')
    widths={'U32':4,'BF16':2,'F16':2,'F32':4,'I32':4,'I64':8,'U8':1,'BOOL':1}
    target={};cursor=0
    for name,e in sorted(entries.items()):
        shape=e['shape'].copy()
        if name in vocabulary:shape[0]=new_size
        length=math.prod(shape)*widths[e['dtype']]
        target[name]={'shape':shape,'dtype':e['dtype'],'data_offsets':[cursor,cursor+length]};cursor+=length
    if shutil.disk_usage(out.parent).free<cursor+2*2**30:raise RuntimeError('Require checkpoint size plus2GiB free')
    out.mkdir(mode=0o700)
    report={'status':'incomplete','base':str(base),'base_unchanged':True,'old_vocab_size':old_size,'new_vocab_size':new_size,
            'source_tensor_bytes':sum(e['data_offsets'][1]-e['data_offsets'][0] for e in entries.values()),
            'output_tensor_bytes':cursor,'changed_tensor_shapes':sorted(vocabulary),'all_retained_weight_bytes_copied_verbatim':True,
            'reasoning_improvement_proven':False,'quality_validated':False,'started':time.time()}
    def save():(out/'pruning-report.json').write_text(json.dumps(report,indent=2)+'\n')
    last_pressure_check=0.0
    def guard():
        nonlocal last_pressure_check
        now=time.monotonic()
        if now-last_pressure_check>=1:
            last_pressure_check=now
            if subprocess.check_output(['/usr/sbin/sysctl','-n','kern.memorystatus_vm_pressure_level'],text=True).strip()!='1':
                raise MemoryError('Host memory pressure rose; stop export')
        if time.time()-report['started']>570:raise TimeoutError('Export time budget expired')
    runs=[]
    for old in keep:
        if runs and old==runs[-1][1]:runs[-1][1]+=1
        else:runs.append([old,old+1])
    header=json.dumps(target,separators=(',',':')).encode();header+=b' '*((-len(header))%8);start=8+len(header)
    try:
        guard()
        with (out/'model.safetensors').open('xb+') as dst:
            dst.write(struct.pack('<Q',len(header)));dst.write(header);dst.truncate(start+cursor)
            for name,e in sorted(entries.items()):
                dst.seek(start+target[name]['data_offsets'][0])
                with open(e['file'],'rb') as src:
                    row_bytes=math.prod(e['shape'][1:])*widths[e['dtype']]
                    segments=[(lo*row_bytes,(hi-lo)*row_bytes) for lo,hi in runs] if name in vocabulary else [(0,e['data_offsets'][1]-e['data_offsets'][0])]
                    for offset,length in segments:
                        src.seek(e['start']+e['data_offsets'][0]+offset)
                        while length:
                            guard();chunk=src.read(min(length,4*2**20))
                            if not chunk:raise ValueError('Truncated source tensor')
                            dst.write(chunk);length-=len(chunk)
            dst.flush();os.fsync(dst.fileno())
        for f in base.iterdir():
            if not f.is_file() or f.name.endswith('.safetensors') or f.name=='model.safetensors.index.json':continue
            if f.name=='tokenizer.json':shutil.copyfile(audit/'pruned-tokenizer.json',out/f.name)
            elif f.name=='config.json':(out/f.name).write_text(json.dumps(new_cfg,indent=2)+'\n')
            elif f.suffix=='.json':(out/f.name).write_text(json.dumps(config_ids(json.loads(f.read_text())),indent=2)+'\n')
            else:shutil.copyfile(f,out/f.name)
        (out/'model.safetensors.index.json').write_text(json.dumps({'metadata':{'total_size':cursor},'weight_map':{k:'model.safetensors' for k in target}},indent=2))
        from safetensors import safe_open
        with safe_open(out/'model.safetensors',framework='numpy') as check:
            if set(check.keys())!=set(target):raise ValueError('Saved tensor coverage differs')
            for name,e in target.items():
                if check.get_slice(name).get_shape()!=e['shape']:raise ValueError('Saved tensor shape differs')
        report['status']='saved_unvalidated';report['tensor_bytes_saved']=report['source_tensor_bytes']-cursor
    except BaseException as error:
        report['error']=type(error).__name__+': '+str(error);raise
    finally:
        report.update(seconds=time.time()-report['started'],max_rss_bytes=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
        save()


if __name__=='__main__':main()
