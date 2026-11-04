"""Read only the supported original heavy wrapper's owned control record.

This is deliberately separate from private0600 custody evidence. No global
native-core context is initialized and no file, permission or owner is changed.
"""
import os
from pathlib import Path
import pwd
import re
import stat


class OwnedHeavyLease:
    def __init__(self, core, root, path, require):
        self.core, self.require = core, require
        self.root, self.path = Path(root), Path(path)
        self.root_identity = self.parent_identity = None
        home = Path(pwd.getpwuid(os.getuid()).pw_dir)
        base = home / '.aglit-ai/deploy/aglit-ai/.deploy-locks'
        relative = self.path.parent.parent.relative_to(base)
        require(self.path.is_absolute() and self.path.name == 'owner.json'
                and self.path.parent.name == 'build.lease'
                and (str(relative) == '.' or len(relative.parts) == 2
                     and relative.parts[0] in ('build-invocations', 'pipeline-builds')
                     and re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', relative.parts[1])),
                'lease-owned-namespace')
    def directory(self, fd):
        core = self.core
        value = os.fstat(fd)
        # A heartbeat replaces owner.json and changes parent mtime/ctime. Its
        # original inode/birth, access metadata and volume must remain exact.
        return {'device': value.st_dev, 'invariant': core['invariant'](value),
                'birth': core['birth'](fd), 'metadata': core['metadata'](fd),
                'volume': core['volume'](fd)}

    def check_parents(self, root_fd, parent_fd):
        core, require = self.core, self.require
        root_identity, parent_identity = self.directory(root_fd), self.directory(parent_fd)
        require(parent_identity['device'] == root_identity['device']
                and parent_identity['volume'] == root_identity['volume'], 'lease-owned-volume')
        if self.root_identity is None:
            self.root_identity, self.parent_identity = root_identity, parent_identity
        require(self.root.resolve() == self.root and self.path.parent.resolve() == self.path.parent
                and root_identity == self.root_identity and parent_identity == self.parent_identity,
                'lease-owned-parent')
        for fd, path in ((root_fd, self.root), (parent_fd, self.path.parent)):
            named = path.lstat()
            require(named.st_dev == os.fstat(fd).st_dev
                    and core['invariant'](named) == core['invariant'](os.fstat(fd)),
                    'lease-owned-parent')

    def read(self):
        # The supported heartbeat atomically replaces owner.json. Reopen after
        # a colliding read; every attempt still checks the full file and parents.
        # Callers separately require the original stable owner fields to match.
        for attempt in range(3):
            try:
                return self._read_once()
            except RuntimeError as error:
                if str(error) not in ('lease-owned-open', 'lease-owned-bytes', 'Directory changed while opening') or attempt == 2:
                    raise

    def _read_once(self):
        core, require = self.core, self.require
        root_fd = core['open_dir'](self.root)
        parent_fd = None
        try:
            parent_fd = core['open_dir'](self.path.parent)
            self.check_parents(root_fd, parent_fd)
            named = os.stat(self.path.name, dir_fd=parent_fd, follow_symlinks=False)
            require(stat.S_ISREG(named.st_mode) and named.st_uid == os.getuid()
                    and named.st_dev == self.parent_identity['device']
                    and named.st_nlink == 1 and not named.st_flags
                    and 0 < named.st_size <= 65536, 'lease-owned-file')
            require(stat.S_IMODE(named.st_mode) in (0o600, 0o644), 'lease-owned-mode')
            fd = os.open(self.path.name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=parent_fd)
            try:
                require(core['same_named'](fd, named), 'lease-owned-open')
                birth, metadata = core['birth'](fd), core['metadata'](fd)
                raw = os.read(fd, 65537)
                require(len(raw) == named.st_size and core['same_named'](fd, named)
                        and core['same_named'](fd, os.stat(self.path.name, dir_fd=parent_fd,
                                                         follow_symlinks=False))
                        and core['birth'](fd) == birth and core['metadata'](fd) == metadata
                        and core['volume'](fd) == self.root_identity['volume'],
                        'lease-owned-bytes')
                value = core['strict'](raw)
                require(isinstance(value, dict)
                        and set(value) == {'pid', 'label', 'family', 'hostname', 'cwd', 'startedAt', 'heartbeatAt'},
                        'lease-owned-schema')
                self.check_parents(root_fd, parent_fd)
                return raw, value
            finally:
                os.close(fd)

        finally:
            if parent_fd is not None:
                os.close(parent_fd)
            os.close(root_fd)
