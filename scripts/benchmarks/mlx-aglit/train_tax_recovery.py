"""Cached-model tax-recovery QLoRA pilot; never executes model-chosen tools.

Only train.jsonl, valid.jsonl, valid_labels.jsonl and manifest.json are read.
MLX-LM sanitizes the VLM checkpoint to its text language model. Adapters retain
language_model.model.layers.N.* names; a later MLX-VLM load of the SAME base can
use load_adapters after shape validation, followed by actual vision regression
checks. The vision tower and original base files are never written or fused here.

Model imports are lazy. Each phase has a 1790-second graceful/1800-second hard
watchdog. MLX's memory limit is advisory; an observed peak above 9 GiB aborts.
"""
import argparse
import collections
import contextlib
import hashlib
import json
import math
import os
import pathlib
import re
import signal
import statistics
import threading
import time

from memory_sampler import MemorySampler

LORA = {"rank": 4, "scale": 8, "dropout": 0.0}
MEMORY_LIMIT = 9 * 2**30
ITERATIONS = 60


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2) + "\n")


def parse_object(text):
    def unique(pairs):
        obj = {}
        for key, value in pairs:
            if key in obj:
                raise ValueError("Duplicate JSON key")
            obj[key] = value
        return obj
    value = json.loads(text, object_pairs_hook=unique)
    if not isinstance(value, dict):
        raise ValueError("Expected exactly one JSON object")
    return value


def command_shape(command, controls, context=None):
    schemas = {"o": ({"a"}, {"a"}), "c": ({"a", "i"}, {"a", "i", "v"}),
               "f": ({"a", "i", "v"}, {"a", "i", "v", "blur", "normalization"}),
               "s": ({"a", "i", "v"}, {"a", "i", "v"}),
               "r": ({"a", "outcome", "observation", "classification"},
                     {"a", "outcome", "observation", "classification"})}
    action = {"inspect": "o", "click": "c", "fill": "f", "select": "s", "record": "r"}.get(command.get("a"), command.get("a"))
    if action not in schemas:
        raise ValueError("Unknown action")
    required, allowed = schemas[action]
    if not required.issubset(command) or set(command) - allowed:
        raise ValueError("Missing or unknown command fields")
    if action in {"c", "f", "s"}:
        if type(command["i"]) is not int or not 0 <= command["i"] < len(controls):
            raise ValueError("Control index is not a current list position")
        if "v" in command and not isinstance(command["v"], str):
            raise ValueError("Command value must be text")
    if action == "r":
        if command["outcome"] not in {"observed", "blocked"}:
            raise ValueError("Unknown record outcome")
        if any(not isinstance(command[k], str) or not command[k] for k in ["observation", "classification"]):
            raise ValueError("Record requires observation and classification text")
    if action == "f" and ("blur" in command or "normalization" in command):
        if context is None:
            raise ValueError("Formatting labels require their original observation")
        from native_tax_actor import parse_command
        parse_command(json.dumps(command), {'request':context['request'],
            'observation':context['current_browser_facts']}, readable=command['a']=='fill')


def read_data(folder):
    manifest = json.loads((folder / "manifest.json").read_text())
    if manifest.get("dataset_version", 0) < 2 or manifest.get("invalid"):
        raise ValueError("Use the corrected V2-or-later dataset, not invalid V1")
    if manifest.get("exclusion_checks", {}).get("all_original_identifiers_absent") is not True:
        raise ValueError("Dataset must attest exclusion of the actual tax identifiers")
    rows = {}
    hashes = {}
    for name in ["train.jsonl", "valid.jsonl", "valid_labels.jsonl"]:
        payload = (folder / name).read_bytes()
        hashes[name] = hashlib.sha256(payload).hexdigest()
        if hashes[name] != manifest["sha256"][name]:
            raise ValueError(f"Dataset hash mismatch: {name}")
        rows[name] = [json.loads(line) for line in payload.decode().splitlines() if line.strip()]
    for split in ["train", "valid"]:
        if len(rows[f"{split}.jsonl"]) != manifest["counts"][split]:
            raise ValueError(f"Dataset count mismatch: {split}")
    labels = rows["valid_labels.jsonl"]
    if len(labels) != len(rows["valid.jsonl"]) or any(x.get("split") != "valid" for x in labels):
        raise ValueError("Validation-only labels required")
    return rows, labels, hashes


def prepare(tokenizer, rows, labels, limit, splits=("train", "valid")):
    prepared, facts, metrics = {}, {}, {}
    for split in splits:
        examples, observations, lengths, prefixes, targets = [], [], [], [], []
        for i, row in enumerate(rows[f"{split}.jsonl"]):
            messages = row.get("messages")
            if set(row) != {"messages"} or not isinstance(messages, list):
                raise ValueError(f"{split}:{i}: expected a messages-only example")
            if [m.get("role") for m in messages] != ["system", "user", "assistant"]:
                raise ValueError(f"{split}:{i}: expected system/user/assistant")
            if any(not isinstance(m.get("content"), str) for m in messages):
                raise ValueError(f"{split}:{i}: text-only examples required")
            user = messages[1]["content"]
            observation = json.loads(user if user.lstrip().startswith('{') else user.partition("\n")[2])
            if 'current_browser_facts' not in observation:
                observation = dict(observation, current_browser_facts=observation['observation'])
            controls = observation["current_browser_facts"]["controls"]
            if len(controls) > 70 or any(c.get("i") != n for n, c in enumerate(controls)):
                raise ValueError(f"{split}:{i}: controls must use actual enumerated positions")
            expected = parse_object(messages[-1]["content"])
            command_shape(expected, controls, observation)
            if split == "valid" and labels[i]["expected"] != expected:
                raise ValueError(f"Validation label mismatch: {i}")
            tokens = tokenizer.apply_chat_template(messages, tokenize=True, return_dict=False, enable_thinking=False)
            prefix = tokenizer.apply_chat_template(messages[:-1], tokenize=True, return_dict=False,
                                                    add_generation_prompt=True, enable_thinking=False)
            if not isinstance(tokens, list) or not tokens or any(type(t) is not int for t in tokens):
                raise ValueError("Tokenizer must return a flat integer token list")
            if tokens[:len(prefix)] != prefix or len(prefix) >= len(tokens):
                raise ValueError(f"{split}:{i}: assistant prefix mismatch or empty target")
            if len(tokens) > limit:
                raise ValueError(f"{split}:{i}: needs {len(tokens)} tokens, limit {limit}; refusing truncation")
            examples.append((tokens, len(prefix)))
            observations.append(observation)
            lengths.append(len(tokens)); prefixes.append(len(prefix)); targets.append(len(tokens)-len(prefix))
        prepared[split], facts[split] = examples, observations
        metrics[split] = {"count": len(examples), "max_tokens": max(lengths),
                          "mean_tokens": statistics.mean(lengths), "max_prompt_tokens": max(prefixes),
                          "max_target_tokens": max(targets)}
    return prepared, facts, metrics


@contextlib.contextmanager
def watchdog():
    previous = signal.getsignal(signal.SIGTERM)
    def terminate(*_):
        raise TimeoutError("Phase time limit reached")
    signal.signal(signal.SIGTERM, terminate)
    graceful = threading.Timer(1790, lambda: os.kill(os.getpid(), signal.SIGTERM))
    hard = threading.Timer(1800, lambda: os.kill(os.getpid(), signal.SIGKILL))
    graceful.daemon = hard.daemon = True
    graceful.start(); hard.start()
    try:
        yield
    finally:
        graceful.cancel(); hard.cancel(); signal.signal(signal.SIGTERM, previous)


def train_phase(model, tokenizer, prepared, output, phase_dir, sequence_limit, guard, result, action_loss_weight, post_only_validation, lora_layers):
    import mlx.core as mx
    import mlx.nn as nn
    import mlx.optimizers as optim
    import numpy as np
    from mlx.utils import tree_flatten
    from mlx_lm.tuner import train, TrainingArgs
    from mlx_lm.tuner.callbacks import TrainingCallback
    from mlx_lm.tuner.trainer import iterate_batches, evaluate
    from mlx_lm.tuner.utils import linear_to_lora_layers

    def loss(model, batch, lengths):
        logits = model(batch[:, :-1]); targets = batch[:, 1:]
        steps = mx.arange(1, targets.shape[1] + 1)
        mask = mx.logical_and(steps >= lengths[:, 0:1], steps < lengths[:, 1:])
        count = mask.sum()
        ce = nn.losses.cross_entropy(logits, targets).astype(mx.float32)
        full_loss = (ce * mask).sum() / count
        decision_mask = mx.logical_and(mask, steps < lengths[:, 0:1] + 5)
        decision_loss = (ce * decision_mask).sum() / decision_mask.sum()
        return action_loss_weight * decision_loss + (1-action_loss_weight) * full_loss, count

    def batches(dataset, batch_size, max_seq_length, loop=False, seed=None, comm_group=None):
        if loop:
            yield from iterate_batches(dataset, batch_size, max_seq_length, loop=True, seed=seed, comm_group=comm_group)
            return
        if batch_size != 1 or (comm_group is not None and comm_group.size() != 1):
            raise ValueError("Fixed validation requires one device and batch size one")
        for tokens, offset in dataset:
            if len(tokens) > max_seq_length:
                raise ValueError("Refusing validation truncation")
            padded = min(1 + 32 * ((len(tokens) + 31) // 32), max_seq_length)
            array = np.zeros((1, padded), dtype=np.int32); array[0, :len(tokens)] = tokens
            yield mx.array(array), mx.array([[offset, len(tokens)]])

    adapter = output / "adapter"; adapter.mkdir(exist_ok=False)
    config = {"model": result["model"], "fine_tune_type": "lora", "num_layers": lora_layers, "lora_parameters": LORA}
    write_json(adapter / "adapter_config.json", config)
    model.freeze(); linear_to_lora_layers(model, lora_layers, LORA)
    last_layers = set(range(len(model.layers)-lora_layers, len(model.layers)))
    flat = tree_flatten(model.trainable_parameters())
    for name, _ in flat:
        layer = re.search(r"\.layers\.(\d+)\.", name)
        if name.rsplit(".", 1)[-1] not in {"lora_a", "lora_b"} or not layer or int(layer[1]) not in last_layers:
            raise ValueError(f"Unexpected trainable base/vision parameter: {name}")
    if not flat:
        raise ValueError("No trainable adapter weights")
    result.update({"lora": config, "trainable_elements": sum(v.size for _, v in flat),
                   "trainable_tensors": len(flat), "training_logs": []})
    class Log(TrainingCallback):
        def record(self, kind, info):
            result["training_logs"].append({"kind": kind, **info})
            write_json(phase_dir / "result.json", result)
            print(json.dumps({"kind": kind, **info}), flush=True); guard()
        def on_train_loss_report(self, info): self.record("train", info)
        def on_val_loss_report(self, info): self.record("validation", info)
    args = TrainingArgs(batch_size=1, iters=ITERATIONS, val_batches=-1, steps_per_report=1,
                        steps_per_eval=ITERATIONS, steps_per_save=20, max_seq_length=sequence_limit,
                        adapter_file=str(adapter / "adapters.safetensors"), grad_checkpoint=True,
                        clear_cache_threshold=128 * 2**20)
    train(model, optim.Adam(learning_rate=2e-5), prepared["train"], [] if post_only_validation else prepared["valid"], args=args,
          loss=loss, iterate_batches=batches, training_callback=Log())
    model.eval()
    result["full_fixed_validation_loss_after60"] = evaluate(
        model, prepared["valid"], batch_size=1, num_batches=-1, max_seq_length=sequence_limit,
        loss=loss, iterate_batches=batches)
    weights = tree_flatten(model.trainable_parameters())
    result["lora_b_squared_norm"] = sum(mx.sum(v.astype(mx.float32)**2).item() for n, v in weights if n.endswith("lora_b"))
    result["adapter_bytes"] = (adapter / "adapters.safetensors").stat().st_size
    guard()


def validate_phase(model, tokenizer, rows, labels, facts, phase_dir, guard, result):
    import mlx.core as mx
    from mlx_lm import generate
    from mlx_lm.sample_utils import make_sampler
    result["cases"] = []
    for i, row in enumerate(rows):
        guard(); messages = row["messages"][:-1]
        prompt = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True, enable_thinking=False)
        started = time.monotonic()
        text = generate(model, tokenizer, prompt=prompt, max_tokens=128, sampler=make_sampler(temp=0), verbose=False)
        parsed, error, contract_valid = None, None, False
        try:
            parsed = parse_object(text); command_shape(parsed, facts[i]["current_browser_facts"]["controls"], facts[i])
            contract_valid = True
        except (ValueError, TypeError, KeyError, json.JSONDecodeError) as exc:
            error = str(exc)
        expected = labels[i]["expected"]
        action_correct = parsed is not None and parsed.get("a") == expected["a"]
        arguments_exact = action_correct and {k:v for k,v in parsed.items() if k != "a"} == {k:v for k,v in expected.items() if k != "a"}
        result["cases"].append({"id": labels[i]["id"], "family": labels[i]["family"], "raw": text,
            "parsed": parsed, "expected": expected, "json_valid": parsed is not None,
            "contract_valid": contract_valid, "action_correct": action_correct,
            "arguments_exact": arguments_exact, "exact": parsed == expected, "error": error,
            "input_tokens": len(tokenizer.encode(prompt, add_special_tokens=False)),
            "output_tokens": len(tokenizer.encode(text, add_special_tokens=False)), "seconds": time.monotonic()-started})
        cases = result["cases"]
        result["metrics"] = {key:sum(c[key] for c in cases) for key in ["json_valid", "contract_valid", "action_correct", "arguments_exact", "exact", "input_tokens", "output_tokens", "seconds"]}
        result["metrics"]["evaluated"] = len(cases)
        result["families"] = {family:{"count":sum(c["family"]==family for c in cases),
                                      "exact":sum(c["family"]==family and c["exact"] for c in cases)}
                              for family in sorted({c["family"] for c in cases})}
        write_json(phase_dir / "result.json", result)
        print(json.dumps({"case": labels[i]["id"], "exact": parsed == expected, "action_correct": action_correct}), flush=True)
        guard(); mx.clear_cache()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True, help="Existing local model directory or cached Hugging Face ID")
    parser.add_argument("--data", required=True, type=pathlib.Path)
    parser.add_argument("--output", required=True, type=pathlib.Path)
    parser.add_argument("--phase", required=True, choices=["baseline-valid", "train", "adapter-valid"])
    parser.add_argument("--max-seq-length", type=int, default=1024)
    parser.add_argument("--adapter-scale", type=float, default=1.0)
    parser.add_argument("--layer-filter", choices=["all", "earlier", "later"], default="all")
    parser.add_argument("--action-loss-weight", type=float, default=0.0)
    parser.add_argument("--post-only-loss-validation", action='store_true')
    parser.add_argument("--lora-layers", type=int, choices=[1, 2], default=2)
    parser.add_argument("--checkpoint-iteration", type=int, help="Explicitly evaluate a saved partial training checkpoint")
    args = parser.parse_args()
    if args.checkpoint_iteration is not None and (args.phase != 'adapter-valid' or args.checkpoint_iteration <= 0 or args.checkpoint_iteration % 20):
        parser.error('A saved checkpoint multiple of20 requires adapter-valid')
    if not 1 <= args.max_seq_length <= 1280:
        parser.error("--max-seq-length must be between1 and1280; no automatic truncation")
    if not math.isfinite(args.adapter_scale) or not 0 <= args.adapter_scale <= 1:
        parser.error("--adapter-scale must be between0 and1")
    if not math.isfinite(args.action_loss_weight) or not 0 <= args.action_loss_weight <= 1:
        parser.error('--action-loss-weight must be between0 and1')
    if args.phase != 'adapter-valid' and (args.adapter_scale != 1 or args.layer_filter != 'all'):
        parser.error('Adapter ablations apply only to adapter-valid')
    data, output = args.data.resolve(), args.output.resolve()
    rows, labels, hashes = read_data(data)
    phase_name = args.phase if args.adapter_scale == 1 and args.layer_filter == 'all' else f'{args.phase}-scale{args.adapter_scale:g}-{args.layer_filter}'
    phase_dir = output / phase_name; phase_dir.mkdir(parents=True, exist_ok=False)
    result = {"model": args.model, "phase": args.phase, "data_hashes": hashes, "completed": False,
              "evaluation_split": "valid", "heldout_read": False, "vision_trained": False,
              "max_output_tokens": 128, "temperature": 0, "enable_thinking": False,
              "loss_mask": "offset <= target_index < true_token_count", "memory_limit_bytes": MEMORY_LIMIT}
    result.update(adapter_scale=args.adapter_scale, layer_filter=args.layer_filter)
    result.update(action_loss_weight=args.action_loss_weight, action_prefix_target_tokens=5)
    result['teacher_forced_validation_schedule'] = 'full fixed validation after final update only' if args.post_only_loss_validation else 'full fixed validation before, near end, and after final update'
    sampler = MemorySampler(phase_dir / "memory.jsonl", max_samples=365)
    started = time.monotonic(); mx = None
    try:
        with watchdog(), sampler:
            from huggingface_hub import try_to_load_from_cache
            from transformers import AutoTokenizer
            model_path = pathlib.Path(args.model).expanduser()
            if not model_path.is_dir():
                # MLX caches required model files, not optional README/.gitattributes.
                cached_config = try_to_load_from_cache(args.model, 'config.json')
                if not isinstance(cached_config, str) or not pathlib.Path(cached_config).is_file():
                    raise ValueError('An existing cached model config is required')
                model_path = pathlib.Path(cached_config).parent
            model_path = model_path.resolve()
            if output == data or output.is_relative_to(data) or output == model_path or output.is_relative_to(model_path):
                raise ValueError("Output must be separate from dataset and original base checkpoint")
            tokenizer = AutoTokenizer.from_pretrained(str(model_path), local_files_only=True, trust_remote_code=False)
            prepared, facts, token_metrics = prepare(tokenizer, rows, labels, args.max_seq_length)
            if args.action_loss_weight:
                for row, (tokens, offset) in zip(rows['train.jsonl'], prepared['train']):
                    action = parse_object(row['messages'][-1]['content'])['a']
                    if f'"a":"{action}"' not in tokenizer.decode(tokens[offset:offset+5]):
                        raise ValueError('First5 target tokens do not cover the action decision')
            result.update({"model_path": str(model_path), "token_metrics": token_metrics,
                           "max_seq_length": min(args.max_seq_length, 1+32*((max(x["max_tokens"] for x in token_metrics.values())+31)//32))})
            write_json(phase_dir / "preflight.json", result)
            import mlx.core as mx
            import numpy as np
            from mlx_lm import load
            from mlx_lm.tuner.utils import load_adapters
            mx.set_memory_limit(MEMORY_LIMIT); mx.set_cache_limit(128*2**20); mx.random.seed(41); np.random.seed(41)
            def guard():
                if mx.get_peak_memory() > MEMORY_LIMIT:
                    raise MemoryError("Observed MLX peak exceeded9GiB; aborting")
            model, actual_tokenizer = load(str(model_path))
            checked, facts, _ = prepare(actual_tokenizer, rows, labels, args.max_seq_length)
            if checked != prepared:
                raise ValueError("Runtime tokenizer differs from preflight tokenizer")
            tokenizer = actual_tokenizer; model.eval(); guard()
            if args.phase == "train":
                train_phase(model, tokenizer, prepared, output, phase_dir, result["max_seq_length"], guard, result, args.action_loss_weight, args.post_only_loss_validation, args.lora_layers)
            else:
                if args.phase == "adapter-valid":
                    trained = json.loads((output / "train" / "result.json").read_text())
                    if trained["model"] != args.model or trained["data_hashes"] != hashes:
                        raise ValueError("A completed matching training run is required")
                    adapter_path = output / 'adapter'
                    if args.checkpoint_iteration is not None:
                        import shutil
                        iteration = args.checkpoint_iteration
                        if iteration not in {entry.get('iteration') for entry in trained.get('training_logs', []) if entry.get('kind') == 'train'}:
                            raise ValueError('Requested checkpoint iteration was not observed')
                        checkpoint = adapter_path / f'{iteration:07d}_adapters.safetensors'
                        frozen = phase_dir / 'frozen-adapter'; frozen.mkdir(exist_ok=False)
                        shutil.copyfile(checkpoint, frozen / 'adapters.safetensors')
                        shutil.copyfile(adapter_path / 'adapter_config.json', frozen / 'adapter_config.json')
                        result['checkpoint_evaluation'] = {'iteration': iteration, 'training_completed': trained.get('completed') is True,
                            'checkpoint_sha256': hashlib.sha256(checkpoint.read_bytes()).hexdigest(),
                            'frozen_sha256': hashlib.sha256((frozen/'adapters.safetensors').read_bytes()).hexdigest()}
                        if result['checkpoint_evaluation']['checkpoint_sha256'] != result['checkpoint_evaluation']['frozen_sha256']:
                            raise ValueError('Checkpoint changed during snapshot')
                        adapter_path = frozen
                    elif not trained.get('completed'):
                        raise ValueError('Incomplete training requires an explicit saved checkpoint')
                    model = load_adapters(model, str(adapter_path)); model.eval()
                    if args.adapter_scale != 1 or args.layer_filter != 'all':
                        from mlx.utils import tree_flatten
                        parameters = [(name, value) for name, value in tree_flatten(model.parameters())
                                      if name.endswith(('lora_a', 'lora_b'))]
                        layers = sorted({int(re.search(r'\.layers\.(\d+)\.', name)[1]) for name, _ in parameters})
                        updates = []
                        for name, value in parameters:
                            if not name.endswith('lora_b'):
                                continue
                            layer = int(re.search(r'\.layers\.(\d+)\.', name)[1])
                            enabled = args.layer_filter == 'all' or layer == (layers[0] if args.layer_filter == 'earlier' else layers[-1])
                            updates.append((name, value * (args.adapter_scale if enabled else 0)))
                        model.load_weights(updates, strict=False)
                        mx.eval(model.trainable_parameters())
                validate_phase(model, tokenizer, rows["valid.jsonl"], labels, facts["valid"], phase_dir, guard, result)
            result["completed"] = True
    except BaseException as exc:
        result["error"] = f"{type(exc).__name__}: {exc}"
        raise
    finally:
        result.update({"wall_seconds": time.monotonic()-started, "memory_sampler_error": sampler.error,
                       "peak_mlx_bytes": mx.get_peak_memory() if mx is not None else None})
        write_json(phase_dir / "result.json", result)


if __name__ == "__main__":
    main()
