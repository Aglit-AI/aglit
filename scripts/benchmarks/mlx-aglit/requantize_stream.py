"""Requantize a cached dense affine4 VLM to affine3 with bounded tensor chunks.

Writes a NEW full checkpoint, preserving unquantized vision tensors and all
processor/tokenizer assets. No model construction, downloads or inference.
Requantizing an already quantized source may degrade quality.
"""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import struct
import subprocess
import time


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--base', type=Path, required=True)
    p.add_argument('--output', type=Path, required=True)
    a = p.parse_args()
    base = a.base.resolve(strict=True)
    out = a.output.resolve()
    if out.exists() or base in out.parents:
        raise ValueError('A new output outside the immutable base is required')
    config = json.loads((base/'config.json').read_text())
    for field in ('quantization', 'quantization_config'):
        q = config.get(field)
        if q and (set(q)-{'group_size','bits','mode'} or q.get('group_size')!=64 or q.get('bits')!=4 or q.get('mode','affine')!='affine'):
            raise ValueError('Only global dense affine4/group64 input is supported')
    if not config.get('quantization'):
        raise ValueError('Missing source quantization configuration')
    entries = {}
    for file in sorted(base.glob('*.safetensors')):
        with file.open('rb') as stream:
            size = struct.unpack('<Q',stream.read(8))[0]
            if size > 32*2**20: raise ValueError('Oversized safetensors header')
            header = json.loads(stream.read(size))
        for name, entry in header.items():
            if name == '__metadata__': continue
            if name in entries: raise ValueError('Duplicate source tensor')
            entries[name] = dict(entry, file=str(file), start=8+size)
    if not entries: raise ValueError('No source tensors')
    quantized = {}
    for name, entry in entries.items():
        if not name.endswith('.scales'): continue
        prefix = name[:-7]
        weight, bias = entries[prefix+'.weight'], entries[prefix+'.biases']
        rows, groups = entry['shape']
        if weight['dtype']!='U32' or weight['shape']!=[rows,groups*8] or entry['dtype'] not in ('BF16','F16') or bias['shape']!=entry['shape'] or bias['dtype']!=entry['dtype']:
            raise ValueError('Unexpected quantized tensor layout: '+prefix)
        quantized[prefix] = rows, groups
    if not quantized: raise ValueError('No quantized modules')
    sizes = {'F32':4,'F16':2,'BF16':2,'U32':4,'I32':4,'I64':8,'U8':1,'BOOL':1}
    target, cursor = {}, 0
    for name, entry in sorted(entries.items()):
        shape = entry['shape'].copy()
        if name.endswith('.weight') and name[:-7] in quantized:
            rows, groups = quantized[name[:-7]]; shape = [rows,groups*6]
        length = math.prod(shape)*sizes[entry['dtype']]
        target[name] = {'dtype':entry['dtype'],'shape':shape,'data_offsets':[cursor,cursor+length]}
        cursor += length
    if shutil.disk_usage(out.parent).free < cursor+2*2**30:
        raise RuntimeError('Insufficient disk for new checkpoint plus2GiB margin')
    out.mkdir(mode=0o700)
    report = {'status':'incomplete','base':str(base),'base_unchanged':True,'source_bits':4,'target_bits':3,
              'source_config_sha256':hashlib.sha256((base/'config.json').read_bytes()).hexdigest(),
              'quantized_modules':len(quantized),'modules_written':0,'started':time.time(),
              'source_tensor_bytes':sum(v['data_offsets'][1]-v['data_offsets'][0] for v in entries.values()),
              'output_tensor_bytes':cursor,'quality_validated':False,
              'vision_parameters_retained':True,'unquantized_tensors_copied_verbatim':True}
    def save(): (out/'compression-metrics.json').write_text(json.dumps(report,indent=2)+'\n')
    def guard():
        level=int(subprocess.check_output(['/usr/sbin/sysctl','-n','kern.memorystatus_vm_pressure_level']))
        if level!=1: raise MemoryError(f'Physical host pressure {level}; stop')
        if time.time()-report['started']>570: raise TimeoutError('Conversion time budget expired')
    guard()
    import numpy as np
    import mlx.core as mx
    mx.set_memory_limit(2*2**30);mx.set_cache_limit(32*2**20);mx.reset_peak_memory()
    def read_rows(name, begin, end):
        e=entries[name];row_bytes=math.prod(e['shape'][1:])*sizes[e['dtype']]
        with open(e['file'],'rb') as f:
            f.seek(e['start']+e['data_offsets'][0]+begin*row_bytes)
            raw=f.read((end-begin)*row_bytes)
        if len(raw)!=(end-begin)*row_bytes:raise ValueError('Truncated source tensor')
        dtype={'U32':'<u4','BF16':'<u2','F16':'<f2'}[e['dtype']]
        array=mx.array(np.frombuffer(raw,dtype=dtype).reshape(end-begin,*e['shape'][1:]))
        return array.view(mx.bfloat16) if e['dtype']=='BF16' else array
    header=json.dumps(target,separators=(',',':')).encode();header+=b' '*((-len(header))%8)
    start=8+len(header)
    try:
        with (out/'model.safetensors').open('xb+') as dst:
            dst.write(struct.pack('<Q',len(header)));dst.write(header);dst.truncate(start+cursor)
            rewritten=set()
            for prefix,(rows,groups) in sorted(quantized.items()):
                for begin in range(0,rows,128):
                    guard();end=min(begin+128,rows)
                    w,s,b=(read_rows(prefix+'.'+k,begin,end) for k in ('weight','scales','biases'))
                    dense=mx.dequantize(w,s,b,group_size=64,bits=4,mode='affine')
                    new=mx.quantize(dense,group_size=64,bits=3,mode='affine');mx.eval(new)
                    for key,tensor in zip(('weight','scales','biases'),new):
                        name=prefix+'.'+key;e=target[name]
                        if tensor.shape!=(end-begin,*e['shape'][1:]):raise ValueError('Requantized shape mismatch')
                        raw=np.array(tensor.view(mx.uint8)).tobytes()
                        row_bytes=math.prod(e['shape'][1:])*sizes[e['dtype']]
                        if len(raw)!=(end-begin)*row_bytes:raise ValueError('Requantized dtype/size mismatch')
                        dst.seek(start+e['data_offsets'][0]+begin*row_bytes);dst.write(raw)
                    del w,s,b,dense,new,tensor,raw;mx.clear_cache()
                rewritten.update(prefix+'.'+k for k in ('weight','scales','biases'))
                report['modules_written']+=1
                if report['modules_written']%32==0:save();print(json.dumps({'modules_written':report['modules_written']}),flush=True)
            for name,e in entries.items():
                if name in rewritten:continue
                # Byte-for-byte preserve unquantized language and vision tensors.
                size=e['data_offsets'][1]-e['data_offsets'][0]
                with open(e['file'],'rb') as source:
                    source.seek(e['start']+e['data_offsets'][0]);dst.seek(start+target[name]['data_offsets'][0])
                    while size:
                        guard();chunk=source.read(min(size,4*2**20))
                        if not chunk:raise ValueError('Truncated original tensor')
                        dst.write(chunk);size-=len(chunk)
            dst.flush();os.fsync(dst.fileno())
        for file in base.iterdir():
            if file.is_file() and file.name not in ('config.json','model.safetensors.index.json') and not file.name.endswith('.safetensors'):
                shutil.copyfile(file,out/file.name)
        for field in ('quantization','quantization_config'):
            if field in config:config[field]={'group_size':64,'bits':3,'mode':'affine'}
        (out/'config.json').write_text(json.dumps(config,indent=2)+'\n')
        (out/'model.safetensors.index.json').write_text(json.dumps({'metadata':{'total_size':cursor},'weight_map':{n:'model.safetensors' for n in target}},indent=2))
        from safetensors import safe_open
        with safe_open(out/'model.safetensors',framework='numpy') as check:
            if set(check.keys())!=set(target):raise ValueError('Saved tensor coverage differs')
            for name,e in target.items():
                if check.get_slice(name).get_shape()!=e['shape']:raise ValueError('Saved shape differs')
        report['status']='saved_unvalidated'
    except BaseException as error:
        report['error']=type(error).__name__+': '+str(error);raise
    finally:
        report.update(seconds=time.time()-report['started'],peak_mlx_bytes=mx.get_peak_memory())
        save()


if __name__=='__main__':main()
