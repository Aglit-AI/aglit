# Shared recovery parent for Model verification archives

The existing native recovery parent can be owner-controlled `0755` inside the
required private `0700` state directory. A Model closed-verification successor
validates that parent as canonical, owned and unwritable by other users instead
of requiring it to be private itself. It never changes existing permissions.

The new `closed-verifications` directory, target/failure directories and receipt
files retain their private custody checks. Source, configuration, recovery and
native command-closure admission are unchanged. Ordinary failed-build archives
keep their existing behavior.
