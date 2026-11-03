"""Shorten schema annotations while retaining complete tool instructions."""
import copy
import hashlib
import json


def tool_schema_budget(tools, description_limit=None):
    if description_limit is not None and not 0 <= description_limit <= 512:
        raise ValueError('Tool description limit must be between 0 and 512')
    original = copy.deepcopy(tools)
    shortened = copy.deepcopy(tools)
    count = 0
    before = 0
    after = 0
    preserved_tools = 0

    def walk(value):
        nonlocal count, before, after, preserved_tools
        if isinstance(value, list):
            for child in value:
                walk(child)
        elif isinstance(value, dict):
            is_tool = isinstance(value.get('name'), str) and (
                value.get('type') in ('function', 'namespace') or
                ('type' not in value and isinstance(value.get('parameters'), dict)))
            for name, child in value.items():
                if name == 'description' and isinstance(child, str):
                    count += 1
                    before += len(child)
                    if is_tool:
                        preserved_tools += 1
                    elif description_limit is not None and len(child) > description_limit:
                        value[name] = child[:description_limit].rstrip() + '…'
                    after += len(value[name])
                elif name not in ('enum', 'const', 'default', 'examples'):
                    walk(child)

    def executable(value):
        if isinstance(value, list):
            return [executable(child) for child in value]
        if isinstance(value, dict):
            return {name: (child if name in ('enum', 'const', 'default', 'examples')
                           else executable(child))
                    for name, child in value.items()
                    if name != 'description' or not isinstance(child, str)}
        return value

    walk(shortened)
    if executable(original) != executable(shortened):
        raise ValueError('Tool compaction changed executable schema')
    encode = lambda value: json.dumps(value, sort_keys=True).encode()
    return shortened, {
        'description_limit': description_limit,
        'description_fields': count,
        'tool_descriptions_preserved': preserved_tools,
        'description_chars_before': before,
        'description_chars_after': after,
        'serialized_bytes_before': len(encode(original)),
        'serialized_bytes_after': len(encode(shortened)),
        'original_sha256': hashlib.sha256(encode(original)).hexdigest(),
        'forwarded_sha256': hashlib.sha256(encode(shortened)).hexdigest(),
        'executable_schema_unchanged': True,
    }
