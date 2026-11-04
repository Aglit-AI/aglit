"""Explicit offline-only per-module LoRA fusion into a NEW full VLM checkpoint.
Run only after coordinator handoff. No downloading, inference, or quality claims.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import resource
import shutil
import signal
import threading
import time
from memory_sampler import MemorySampler


def file_hash(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda:f.read(4*1024**2),b''):h.update(chunk)
    return h.hexdigest()


def main():
    p=argparse.ArgumentParser()
    p.add_argument('--base',type=Path,required=True,help='Existing local complete VLM checkpoint directory')
    p.add_argument('--adapter',type=Path,required=True)
    p.add_argument('--output',type=Path,required=True,help='New nonexistent checkpoint directory')
    p.add_argument('--patch-only',action='store_true',help='Save rewritten tensors plus a pinned base manifest, rather than duplicating all base tensors')
    p.add_argument('--precision',choices=['4bit','fp16'],default='4bit')
    a=p.parse_args()
    if a.precision=='fp16' and not a.patch_only:p.error('Mixed precision currently requires --patch-only')
    base=a.base.resolve(strict=True);adapter=a.adapter.resolve(strict=True);output=a.output.resolve()
    if output.exists() or base in output.parents or adapter in output.parents:
        raise ValueError('Output must be a new directory outside base and adapter')
    if not (base/'config.json').is_file() or not list(base.glob('*.safetensors')):
        raise ValueError('A complete cached local checkpoint is required')
    cfg=json.loads((adapter/'adapter_config.json').read_text())
    if cfg.get('fine_tune_type','lora')!='lora':raise ValueError('Only ordinary LoRA fusion is supported')
    originals={str(f.relative_to(base)):file_hash(f) for f in base.rglob('*') if f.is_file()}
    base_bytes=sum(f.stat().st_size for f in base.rglob('*') if f.is_file())
    output.parent.mkdir(parents=True,exist_ok=True)
    if shutil.disk_usage(output.parent).free < (512*1024**2 if a.patch_only else base_bytes)+2*1024**3:
        raise RuntimeError('Insufficient disk: require full output size plus2GiB margin')
    os.environ['HF_HUB_OFFLINE']='1'
    os.environ['TRANSFORMERS_OFFLINE']='1'
    import mlx.core as mx
    import mlx.nn as nn
    import numpy as np
    from mlx.utils import tree_flatten, tree_unflatten
    from mlx_vlm import load
    from mlx_lm.tuner.utils import load_adapters
    from mlx_lm.tuner.lora import LoRALinear
    limit=9*1024**3
    mx.set_memory_limit(limit)
    mx.reset_peak_memory()
    output.mkdir()
    report={'base':str(base),'adapter':str(adapter),'output':str(output),'started':time.time(),'modules':[],
            'patch_only':a.patch_only,'base_file_sha256':originals,'precision':a.precision,
            'validation_status':'REQUIRED: reload output and evaluate fixed validation plus vision before any quality claim',
            'element_count_semantics':('Counts compare float16 fused coefficients with dequantized original coefficients.' if a.precision=='fp16' else 'Counts compare stored tensor entries (packed weight words, scales, biases), not individual dequantized coefficients.')}
    def guard():
        peak=mx.get_peak_memory();rss=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        if max(peak,rss)>limit:raise RuntimeError('9GiB peak memory guard exceeded')
    def digest(t):
        h=hashlib.sha256();flat=t.reshape(-1)
        for start in range(0,flat.size,262144):h.update(np.array(flat[start:start+262144].view(mx.uint8)).tobytes())
        return h.hexdigest()
    def terminate(*_):raise TimeoutError('Fusion time limit reached')
    signal.signal(signal.SIGTERM,terminate)
    graceful=threading.Timer(890,lambda:os.kill(os.getpid(),signal.SIGTERM));graceful.daemon=True
    hard=threading.Timer(900,lambda:os.kill(os.getpid(),signal.SIGKILL));hard.daemon=True
    graceful.start();hard.start()
    with MemorySampler(output/'fusion-memory.jsonl',max_samples=362) as sampler:
        try:
            model,processor=load(str(base))
            original_parameter_names=set(dict(tree_flatten(model.parameters())))
            expected_parameter_names=original_parameter_names.copy()
            vision_names={name for name in original_parameter_names if name.startswith('vision_tower.') or '.vision_tower.' in name}
            if not vision_names:raise RuntimeError('Full VLM vision parameters are missing')
            model=load_adapters(model,str(adapter));model.eval();guard()
            expected_adapter_names={name for name, _ in tree_flatten(model.parameters()) if name.endswith(('lora_a','lora_b'))}
            saved_adapter=mx.load(str(adapter/'adapters.safetensors'))
            if set(saved_adapter)!=expected_adapter_names:raise RuntimeError('Adapter key coverage differs from expected full adapter')
            if any(not mx.all(mx.isfinite(value)).item() for value in saved_adapter.values()):raise RuntimeError('Adapter contains nonfinite values')
            del saved_adapter
            names=[name for name,module in model.named_modules() if isinstance(module,LoRALinear)]
            if not names:raise RuntimeError('No LoRALinear modules found')
            for name in names:
                module=dict(model.named_modules())[name]
                if not isinstance(module.linear,nn.QuantizedLinear) or module.linear.bits!=4:
                    raise RuntimeError('Expected original4bit quantized LoRA target')
                before={k:v for k,v in tree_flatten(module.linear.parameters())}
                before_hash={k:digest(v) for k,v in before.items()}
                comparison=before
                if a.precision=='fp16':
                    linear=module.linear
                    dense=mx.dequantize(linear.weight,linear.scales,linear.biases,
                        group_size=linear.group_size,bits=linear.bits,mode=linear.mode).astype(mx.float32)
                    out_dims,in_dims=dense.shape
                    fused=nn.Linear(in_dims,out_dims,bias='bias' in linear)
                    fused.weight=(dense+((module.scale*module.lora_b.T)@module.lora_a.T).astype(mx.float32)).astype(mx.float16)
                    comparison={'weight':dense.astype(mx.float16)}
                    if 'bias' in linear:
                        fused.bias=linear.bias.astype(mx.float16);comparison['bias']=fused.bias
                    del dense,linear
                else:
                    fused=module.fuse(dequantize=False)
                mx.eval(fused.parameters());guard()
                after=dict(tree_flatten(fused.parameters()))
                if set(comparison)!=set(after):raise RuntimeError('Unexpected fused tensor schema')
                counts={k:int(mx.sum(comparison[k]!=after[k]).item()) for k in comparison}
                report['modules'].append({'name':name,'bits':getattr(fused,'bits',16),'group_size':getattr(fused,'group_size',None),
                    'storage':'float16_linear' if a.precision=='fp16' else 'quantized',
                    'tensor_shapes':{k:list(v.shape) for k,v in after.items()},
                    'patch_tensor_keys':list(after) if a.precision=='fp16' else [k for k,n in counts.items() if n],
                    'comparison_space':'dequantized_fp16_coefficients' if a.precision=='fp16' else 'stored_quantized_entries',
                    'before_sha256':before_hash,'after_sha256':{k:digest(v) for k,v in after.items()},
                    'changed_stored_elements':counts,'changed_tensor_count':sum(n>0 for n in counts.values())})
                model.update_modules(tree_unflatten([(name,fused)]))
                expected_parameter_names.difference_update(f'{name}.{k}' for k in before)
                expected_parameter_names.update(f'{name}.{k}' for k in after)
                del module,before,after,fused,comparison
                mx.clear_cache();guard()
            if any(isinstance(m,LoRALinear) for _,m in model.named_modules()):raise RuntimeError('Unfused adapter remains')
            weights=dict(tree_flatten(model.parameters()))
            if set(weights)!=expected_parameter_names:raise RuntimeError('Fused model parameter coverage changed unexpectedly')
            report['vision_tensor_count']=len(vision_names)
            if a.patch_only:
                changed={f"{module['name']}.{key}" for module in report['modules'] for key in module['patch_tensor_keys']}
                weights={name:tensor for name,tensor in weights.items() if name in changed}
                if set(weights)!=changed:raise RuntimeError('Direct patch tensor coverage mismatch')
            total=sum(v.nbytes for v in weights.values());cap=1024**3
            if shutil.disk_usage(output).free<total+1024**3:raise RuntimeError('Insufficient save space')
            shards=[];current={};size=0
            for name,tensor in weights.items():
                if tensor.nbytes>cap:raise RuntimeError('Single tensor exceeds1GiB shard cap')
                if current and size+tensor.nbytes>cap:shards.append(current);current={};size=0
                current[name]=tensor;size+=tensor.nbytes
            if current:shards.append(current)
            index={'metadata':{'total_size':total},'weight_map':{}}
            for n,shard in enumerate(shards,1):
                name=f'model-{n:05d}-of-{len(shards):05d}.safetensors'
                mx.save_safetensors(str(output/name),shard,metadata={'format':'mlx'})
                index['weight_map'].update({k:name for k in shard});guard()
            index_name='patch.safetensors.index.json' if a.patch_only else 'model.safetensors.index.json'
            (output/index_name).write_text(json.dumps(index,indent=2)+'\n')
            # Preserve all tokenizer/processor/vision/config/code auxiliary files verbatim.
            for source in base.rglob('*'):
                if not a.patch_only and source.is_file() and source.suffix!='.safetensors' and source.name!='model.safetensors.index.json':
                    target=output/source.relative_to(base);target.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(source,target)
            report['changed_tensor_count']=sum(m['changed_tensor_count'] for m in report['modules'])
            report['changed_stored_elements']=sum(sum(m['changed_stored_elements'].values()) for m in report['modules'])
            report['base_unchanged']=all(file_hash(base/name)==digest for name,digest in originals.items())
            if not report['base_unchanged']:raise RuntimeError('Original base changed')
            if not report['changed_stored_elements']:raise RuntimeError('All adapter changes rounded away in4bit fusion')
            report['saved_tensor_bytes']=total
            report['requires_original_base']=a.patch_only
            report['status']='saved_unvalidated'
        except BaseException as error:
            report['status']='failed';report['error']=type(error).__name__+': '+str(error)
            raise
        finally:
            graceful.cancel();hard.cancel()
            report['peak_mlx_bytes']=mx.get_peak_memory();report['peak_process_rss_bytes']=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
            report['ended']=time.time()
            (output/'fusion-report.json').write_text(json.dumps(report,indent=2)+'\n')
    if sampler.error:raise RuntimeError('Memory sampler failed: '+sampler.error)
    print(json.dumps({'output':str(output),'status':report['status'],'changed_tensor_count':report['changed_tensor_count']}))

if __name__=='__main__':main()
