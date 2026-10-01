from pathlib import Path

source = Path('scripts/deploy/deploy-remote-mac-app.sh').read_text()
start_marker = 'def restart_supervisor(vm_name, remote_port):'
end_marker = 'def set_managed_supervisor_app_path(vm_name, app_path):'
starts = []
position = 0
while True:
    position = source.find(start_marker, position)
    if position < 0:
        break
    starts.append(position)
    position += len(start_marker)
assert len(starts) == 2

for start in starts:
    end = source.index(end_marker, start)
    calls = []
    state = {'pins': {'live-session': 'current-generation'}}

    def status(vm_name, port):
        return {'supervisor': {'sessionPins': state['pins']}}

    def reload(vm_name, port):
        calls.append((vm_name, port))
        return {'activeGenerationId': 'current-generation'}

    namespace = {
        'supervisor_status': status,
        'reload_managed_supervisor_launch_agent': reload,
    }
    exec(source[start:end], namespace)
    restart = namespace['restart_supervisor']
    try:
        restart('guest', 49118)
    except RuntimeError as exc:
        assert 'pinned session' in str(exc)
    else:
        raise AssertionError('controller restarted with a pinned session')
    assert not calls

    if start == starts[-1]:
        state['pins'] = {}
        result = restart('guest', 49118)
        assert calls == [('guest', 49118)]
        assert result['activeGenerationId'] == 'current-generation'

print('Both managed Mac controller paths defer pinned work and reload when idle.')
