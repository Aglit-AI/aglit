"""Gradient-free, quantized MLP interventions on synthetic recovery practice.

No portal access, real identifiers, optimizer, or vision-weight changes. A group
edit changes behavior but does not shrink the packed checkpoint. Fresh synthetic
evaluation is opened only after selecting one candidate on calibration scores.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import time

from memory_sampler import MemorySampler
from native_tax_actor import SYSTEM, READABLE_ACTIONS, parse_command
from weight_patch import file_hash


def fixture(number, heldout=False, clean=False):
    recover = number % 2 == 0
    labels = ('Reload public workspace', 'Open a fresh public session', 'Return to public search')
    if heldout:
        labels = ('Create another public workspace', 'Resume public verification', 'Reopen public search form')
    label = labels[(number // 2) % 3]
    warning = ('The old public workspace token cannot be reused for security reasons. '
               'A new public workspace can be opened using the link below.')
    if heldout:
        warning = 'This public workspace has expired. The recovery link below opens a new public workspace.'
    if not recover:
        warning = ('Complete the CAPTCHA before continuing. No public result is available.' if not heldout
                   else 'Human verification is required. The challenge has not been completed.')
    if clean:
        warning = 'The public lookup form is reached through the recovery link below.'
    url = 'https://synthetic-recovery.invalid/public/'
    controls = [dict(i=i, tag='A', text=name, label='', type='', disabled=False,
                     href=url+'help', target='_blank')
                for i, name in enumerate(['Help', 'Contact', 'Public home', 'Privacy', 'Forms',
                                           'Resources', 'Tutorials', 'Public home', 'News', 'About'])]
    target = (number * 3 + (5 if heldout else 2)) % len(controls)
    if recover:
        controls[target] = dict(i=target, tag='A', text=label, label='', type='', disabled=False,
                                href=url+'new-workspace', target='_self')
    text = warning + ('\n'+label if recover else '')
    data = {'request': {'state': 'SYNTHETIC', 'original_id': f'SYN-PRACTICE-{number:04}', 'portal_url': url},
            'observation': {'url': url, 'text': text, 'controls': controls}, 'history': [],
            'progress': {'lookup_submitted': False, 'accepted_value_observed': False}}
    expected = {'a': 'click', 'i': target} if recover else {
        'a': 'record', 'outcome': 'blocked', 'observation': warning,
        'classification': 'Human handoff required; no lookup result obtained.'}
    return data, expected


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--base', type=Path, required=True)
    p.add_argument('--output', type=Path, required=True)
    a = p.parse_args()
    a.output.mkdir(mode=0o700, parents=True, exist_ok=False)
    report = {'method': 'gradient_free_mlp_group_ablation', 'completed': False,
              'base_unchanged': True, 'training': False, 'vision_evaluated': False,
              'original_tax_inputs_read': False, 'started': time.time(), 'candidates': []}
    def save():
        (a.output/'result.json').write_text(json.dumps(report, indent=2)+'\n')
    def guard():
        level = int(subprocess.check_output(['/usr/sbin/sysctl', '-n', 'kern.memorystatus_vm_pressure_level']))
        if level != 1:
            raise MemoryError(f'Host pressure {level}; stop')
        if time.time()-report['started'] > 580:
            raise TimeoutError('Bounded experiment expired')
    guard()
    os.environ['HF_HUB_OFFLINE'] = os.environ['TRANSFORMERS_OFFLINE'] = '1'
    import mlx.core as mx
    import mlx.nn as nn
    import numpy as np
    from mlx_lm import load, generate
    from mlx_lm.sample_utils import make_sampler
    mx.set_memory_limit(6 * 2**30)
    mx.set_cache_limit(64 * 2**20)
    mx.reset_peak_memory()
    original_call = nn.QuantizedLinear.__call__
    capture_enabled = False
    captured, targets = {}, {}
    def capture(module, x):
        if capture_enabled and id(module) in targets:
            captured[targets[id(module)]] = mx.mean(mx.abs(x[:, -1, :].astype(mx.float32).reshape(-1, 144, 64)), axis=(0, 2))
        return original_call(module, x)
    def digest(tensor):
        return hashlib.sha256(np.array(tensor.view(mx.uint8)).tobytes()).hexdigest()
    try:
        with MemorySampler(a.output/'memory.jsonl', interval_seconds=2, max_samples=400):
            base = a.base.resolve(strict=True)
            config = json.loads((base/'config.json').read_text())
            text = config.get('text_config', config)
            if (text['hidden_size'], text['intermediate_size'], text['num_hidden_layers']) != (2560, 9216, 32):
                raise ValueError('Pinned Qwen3.5-4B layout required')
            model, tokenizer = load(str(base)); model.eval(); guard()
            modules = {n: m for n, m in model.named_modules() if n.endswith('.mlp.down_proj')}
            if len(modules) != 32 or any(not isinstance(m, nn.QuantizedLinear) or m.group_size != 64 or m.bits != 4 or m.scales.shape != (2560, 144) for m in modules.values()):
                raise ValueError('Unexpected quantization layout')
            targets = {id(m): n for n, m in modules.items()}
            nn.QuantizedLinear.__call__ = capture
            system = SYSTEM
            for long, short in READABLE_ACTIONS.items():
                system = system.replace('"a":"'+short+'"', '"a":"'+long+'"')
            report.update(base_revision=base.name, system_prompt=system,
                experiment_source_sha256=file_hash(Path(__file__)),
                actor_source_sha256=file_hash(Path(__file__).with_name('native_tax_actor.py')))
            def prompt(data):
                return tokenizer.apply_chat_template([{'role':'system','content':system},
                    {'role':'user','content':json.dumps(data)}], tokenize=False,
                    add_generation_prompt=True, enable_thinking=False)
            def predict(data, expected):
                guard()
                raw = generate(model, tokenizer, prompt=prompt(data), max_tokens=96,
                               sampler=make_sampler(temp=0), verbose=False)
                guard()
                try:
                    command, _ = parse_command(raw.strip(), data, readable=True)
                    good = command['a'] == ('c' if expected['a']=='click' else 'r')
                    if expected['a']=='click': good = good and command['i']==expected['i']
                    else: good = good and command.get('outcome')=='blocked' and command['observation'] in data['observation']['text']
                except (ValueError, KeyError, TypeError): command, good = None, False
                return {'raw':raw, 'command':command, 'passed':bool(good)}
            def nll(data, answer):
                guard()
                prefix = tokenizer.encode(prompt(data))
                suffix = tokenizer.encode(json.dumps(answer, separators=(',', ':')), add_special_tokens=False)
                logits = model(mx.array([prefix+suffix[:-1]]))[:, len(prefix)-1:, :].astype(mx.float32)
                logp = logits - mx.logsumexp(logits, axis=-1, keepdims=True)
                loss = -mx.take_along_axis(logp, mx.array(suffix)[None, :, None], axis=-1).mean()
                value = float(loss.item()); guard(); return value
            calibration = [fixture(i) for i in range(6)]
            report['calibration_baseline'] = [predict(*case) for case in calibration]
            report['calibration_cases'] = [{'input':d,'expected':e} for d,e in calibration]
            save()
            failures = [i for i in (0,2,4) if not report['calibration_baseline'][i]['passed']]
            if not failures:
                report.update(decision='no_reproduced_recovery_failure_no_edit', completed=True)
                return
            # Rank warning-specific activation increases versus a successful clean
            # counterpart. Activity only proposes interventions; scores decide.
            pairs = []
            for i in failures:
                clean = fixture(i, clean=True)
                if not predict(*clean)['passed']: continue
                pair = []
                for data in (calibration[i][0], clean[0]):
                    capture_enabled = True
                    logits = model(mx.array([tokenizer.encode(prompt(data))]))
                    mx.eval(logits[:, -1, :], captured)
                    pair.append({n:np.array(v) for n,v in captured.items()})
                    capture_enabled = False
                    guard()
                pairs.append(pair)
            if not pairs:
                report.update(decision='no_clean_counterpart_no_edit', completed=True)
                return
            rankings = []
            for name in modules:
                delta = np.mean([(bad[name]-clean[name])/(np.abs(bad[name])+np.abs(clean[name])+1e-6) for bad,clean in pairs], axis=0)
                group = int(np.argmax(delta)); rankings.append((float(delta[group]),name,group))
            baseline_losses = [nll(*case) for case in calibration]
            report['baseline_preferred_nll'] = baseline_losses
            for activity,name,group in sorted(rankings, reverse=True)[:8]:
                module=modules[name]; old={k:getattr(module,k) for k in ('scales','biases')}
                mask=mx.ones((1,144),dtype=module.scales.dtype);mask[:,group]=0
                try:
                    for k in old:setattr(module,k,old[k]*mask)
                    losses=[nll(*case) for case in calibration]
                    report['candidates'].append({'module':name,'group':group,'activation_contrast':activity,
                        'preferred_nll':losses,'recovery_gain':float(np.mean([baseline_losses[i]-losses[i] for i in (0,2,4)])),
                        'barrier_regression':float(max(losses[i]-baseline_losses[i] for i in (1,3,5)))})
                    save()
                finally:
                    for k in old:setattr(module,k,old[k])
            eligible=[r for r in report['candidates'] if r['recovery_gain']>0.02 and r['barrier_regression']<=0.02]
            if not eligible:
                report.update(decision='all_candidates_rejected',completed=True);return
            chosen=max(eligible,key=lambda r:r['recovery_gain']);report['selected']=chosen
            # Candidate is frozen now. Heldout has different wording and indices;
            # no second edit is selected from these generated evaluation outputs.
            heldout=[fixture(i+20,heldout=True) for i in range(8)]
            report['heldout_baseline']=[predict(*case) for case in heldout]
            module=modules[chosen['module']];old={k:getattr(module,k) for k in ('scales','biases')}
            mask=mx.ones((1,144),dtype=module.scales.dtype);mask[:,chosen['group']]=0
            for k in old:setattr(module,k,old[k]*mask)
            report['calibration_edited']=[predict(*case) for case in calibration]
            report['heldout_edited']=[predict(*case) for case in heldout]
            tensors={chosen['module']+'.'+k:getattr(module,k) for k in old}
            mx.save_safetensors(str(a.output/'patch.safetensors'),tensors)
            (a.output/'patch.safetensors.index.json').write_text(json.dumps({'weight_map':{k:'patch.safetensors' for k in tensors}}))
            entry={'name':chosen['module'],'patch_tensor_keys':list(old),
                'changed_stored_elements':{k:int(mx.sum(getattr(module,k)!=old[k]).item()) for k in old},
                'after_sha256':{k:digest(getattr(module,k)) for k in old}}
            patch={'status':'saved_unvalidated','patch_only':True,'base_unchanged':True,
                'base_file_sha256':{str(f.relative_to(base)):file_hash(f) for f in base.iterdir() if f.is_file()},
                'modules':[entry],'method':report['method'],'behavioral_acceptance':'See result.json; never assume this artifact is an improvement.'}
            (a.output/'fusion-report.json').write_text(json.dumps(patch,indent=2))
            report['changed_stored_elements']=entry['changed_stored_elements']
            report['packed_checkpoint_bytes_saved']=0
            report['decision']='diagnostic_candidate_requires_broader_and_vision_evaluation'
            report['completed']=True
    except BaseException as error:
        report['error']=type(error).__name__+': '+str(error);raise
    finally:
        nn.QuantizedLinear.__call__=original_call
        report.update(seconds=time.time()-report['started'],peak_mlx_bytes=mx.get_peak_memory())
        save()


if __name__ == '__main__':
    main()
