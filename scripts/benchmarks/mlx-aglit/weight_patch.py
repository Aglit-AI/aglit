"""Load rewritten quantized or mixed-precision tensors against their pinned base."""
import hashlib
import json
from pathlib import Path


def file_hash(file):
    h = hashlib.sha256()
    with file.open('rb') as stream:
        for chunk in iter(lambda: stream.read(4 * 1024**2), b''):
            h.update(chunk)
    return h.hexdigest()


def apply_weight_patch(model, base, directory):
    import mlx.core as mx
    import mlx.nn as nn
    import numpy as np
    from mlx.utils import tree_flatten, tree_unflatten
    directory = Path(directory).resolve(strict=True)
    base = Path(base).resolve(strict=True)
    report = json.loads((directory / 'fusion-report.json').read_text())
    if report.get('status') != 'saved_unvalidated' or not report.get('patch_only') or not report.get('base_unchanged'):
        raise ValueError('Expected a completed direct-tensor fusion artifact')
    for name, expected in report['base_file_sha256'].items():
        relative = Path(name)
        if relative.is_absolute() or '..' in relative.parts or file_hash(base / relative) != expected:
            raise ValueError('Original base file does not match pinned patch: ' + name)
    expected = {f"{entry['name']}.{key}": entry['after_sha256'][key]
                for entry in report['modules'] for key in entry.get('patch_tensor_keys',
                    [k for k,n in entry['changed_stored_elements'].items() if n])}
    dense_modules = {entry['name']: entry for entry in report['modules'] if entry.get('storage') == 'float16_linear'}
    modules = dict(model.named_modules())
    if not expected or any('vision' in name or not name.startswith('language_model.model.layers.') for name in expected):
        raise ValueError('Expected language-layer tensor changes only')
    index = json.loads((directory / 'patch.safetensors.index.json').read_text())
    if set(index['weight_map']) != set(expected):
        raise ValueError('Patch index differs from recorded changed tensors')
    weights = {}
    for name in set(index['weight_map'].values()):
        if Path(name).name != name or not name.endswith('.safetensors'):
            raise ValueError('Invalid patch shard name')
        shard = mx.load(str(directory / name))
        if set(shard) & set(weights):
            raise ValueError('Duplicate patch tensor')
        weights.update(shard)
    original = dict(tree_flatten(model.parameters()))
    if set(weights) != set(expected):
        raise ValueError('Patch tensor coverage mismatch')
    for name, tensor in weights.items():
        module_name,key=name.rsplit('.',1)
        if module_name in dense_modules:
            source_module=modules.get(module_name)
            if not isinstance(source_module,nn.QuantizedLinear) or source_module.bits!=4:
                raise ValueError('Mixed-precision target is not an original4bit linear module')
            shape=(source_module.weight.shape[0],source_module.weight.shape[1]*8) if key=='weight' else (source_module.weight.shape[0],)
            if key not in {'weight','bias'} or key=='bias' and 'bias' not in source_module or tensor.shape!=shape or tensor.dtype!=mx.float16:
                raise ValueError('Mixed-precision shape or dtype mismatch: '+name)
        elif name not in original or tensor.shape != original[name].shape or tensor.dtype != original[name].dtype:
            raise ValueError('Patch shape or dtype mismatch: ' + name)
        h = hashlib.sha256()
        flat = tensor.reshape(-1)
        for start in range(0, flat.size, 262144):
            h.update(np.array(flat[start:start + 262144].view(mx.uint8)).tobytes())
        if h.hexdigest() != expected[name]:
            raise ValueError('Patch tensor checksum mismatch: ' + name)
    replacements=[]
    for name,entry in dense_modules.items():
        weight=weights[name+'.weight']
        has_bias='bias' in modules[name]
        if set(entry['patch_tensor_keys'])!=({'weight','bias'} if has_bias else {'weight'}):
            raise ValueError('Mixed-precision module parameter coverage mismatch')
        linear=nn.Linear(weight.shape[1],weight.shape[0],bias=has_bias)
        linear.weight=weight
        if has_bias:linear.bias=weights[name+'.bias']
        replacements.append((name,linear))
    if replacements:model.update_modules(tree_unflatten(replacements))
    model.load_weights(list(weights.items()), strict=False)
    mx.eval(list(weights.values()))
    return {'directory': str(directory), 'direct_tensor_count': len(weights),
            'stored_tensor_bytes': sum(t.nbytes for t in weights.values()), 'base_verified': True}
