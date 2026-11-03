"""Request-local Responses namespace compatibility for the private MLX transport.

This changes wire names only. Tool arguments, call IDs and execution authority
remain with Codex/Aglit. Unsupported tool kinds fail before model dispatch.
"""
import copy
import hashlib


class NamespaceTranslation:
    def __init__(self, request):
        self.request = copy.deepcopy(request)
        self.aliases = {}
        self.originals = {}
        tools = []
        for tool in self.request.get('tools') or []:
            if tool.get('defer_loading'):
                raise ValueError('Deferred tools are not supported by this transport')
            kind = tool.get('type')
            if kind == 'namespace':
                namespace = tool.get('name')
                if not isinstance(namespace, str) or not namespace:
                    raise ValueError('Namespace name required')
                for child in tool.get('tools') or []:
                    if child.get('defer_loading'):
                        raise ValueError('Deferred tools are not supported by this transport')
                    if child.get('type') != 'function' or 'function' in child:
                        raise ValueError('Only explicit function tools are supported inside namespaces')
                    name = child.get('name')
                    if not isinstance(name, str) or not name:
                        raise ValueError('Function name required')
                    original = (namespace, name)
                    alias = 'ns_' + hashlib.sha256((namespace + '\0' + name).encode()).hexdigest()[:24]
                    if original in self.originals or alias in self.aliases:
                        raise ValueError('Duplicate namespaced function')
                    self.originals[original] = alias
                    self.aliases[alias] = original
                    flat = copy.deepcopy(child)
                    flat['name'] = alias
                    flat['description'] = '\n'.join(part for part in [
                        namespace + '.' + name,
                        tool.get('description'), child.get('description')
                    ] if part)
                    tools.append(flat)
            elif kind in ('function', 'shell', 'apply_patch'):
                tools.append(tool)
            else:
                raise ValueError('Unsupported Responses tool kind: ' + str(kind))
        for tool in self.request.get('tools') or []:
            if tool.get('type') != 'namespace' and (tool.get('name') or tool.get('function', {}).get('name')) in self.aliases:
                raise ValueError('Wire function name collision')
        if 'tools' in self.request:
            self.request['tools'] = tools
        self.request['input'] = self._encode_input(self.request.get('input', []))
        choice = self.request.get('tool_choice')
        if isinstance(choice, dict):
            if choice.get('type') != 'function':
                raise ValueError('Unsupported constrained tool choice')
            if choice.get('namespace'):
                choice['name'] = self._alias(choice['namespace'], choice.get('name'))
                choice.pop('namespace')

    def _alias(self, namespace, name):
        try:
            return self.originals[(namespace, name)]
        except KeyError:
            raise ValueError('Namespaced call or choice is not in the current tool catalog') from None

    def _encode_input(self, value):
        if not isinstance(value, list):
            return value
        for item in value:
            if isinstance(item, dict) and item.get('type') == 'function_call' and item.get('namespace'):
                item['name'] = self._alias(item.pop('namespace'), item.get('name'))
        return value

    def decode(self, value):
        if isinstance(value, list):
            return [self.decode(item) for item in value]
        if not isinstance(value, dict):
            return value
        result = copy.deepcopy(value)
        # Traverse only protocol containers, never tool arguments or output text.
        for key in ('item', 'output', 'response'):
            if key in result:
                result[key] = self.decode(result[key])
        if result.get('type') in ('function_call', 'response.function_call_arguments.done'):
            original = self.aliases.get(result.get('name'))
            if original:
                result['namespace'], result['name'] = original
        return result
