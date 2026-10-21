# Existing-password Windows cohort transport

An original remote `windows-host` connection may explicitly opt in with
`"authentication": "maintained-password"`. The closed schema admits only that
value and the original transport/host/user fields. Unknown authentication modes
fail before SSH. Existing key, local Windows and Mac routes retain their behavior.

The Windows-only adapter uses native OpenSSH with the existing user known-hosts
file, strict checking, a fixed destination and one password prompt. It disables
SSH config routing, public-key and interactive fallback for this opt-in. It does
not install a key, grant access, accept a host key or modify the remote machine.

A fresh owner/SYSTEM private operation compiles the fixed native template.
Neither generated source, descriptor nor image contains a credential. Its
transport owner retains native deny-write/delete handles for the exact source,
images and existing known-hosts file, plus no-delete directory handles that
prevent ancestor replacement. SSH config routing and filename expansion are
disabled; unsupported known-hosts path characters, including spaces, fail closed.

The owner creates SSH suspended, assigns a kill-on-close Job, then resumes it.
Timeout, output limits and controller death close the whole owned SSH/askpass/Git
tree; the owner observes zero active Job processes before returning. Askpass
binds the actual SSH parent, the same native transport owner and original
controller PID, birth, image and argv, exact destination/password prompt, and
stdout pipe reader before delivery. A one-use file prevents replay. Source or
transport changes and unsupported native observations deny delivery.

The maintained `scripts/vm/windows/README.md` credential is never materialized or
copied. Local-only, no-replace Git object reads must match the reviewed `908ec796`
blob and current tooling HEAD; the blob header/SHA-1 and full SHA-256 are checked.
Only the one three-token `Aglit VM` row in the first twelve lines is selected.
Password bytes stay in memory and the OpenSSH askpass pipe, never argv,
environment, generated files or logs. No arbitrary credential path/provider is
accepted. Private operation files remain for diagnosis.

The remote public selector program and every receipt, identity, tool and adoption
check remain unchanged. Transport success does not qualify a release. Stable
cohort verification reads an already published exact stable receipt; later
reviewed tooling may verify original saved build bytes without relabeling them.
Local compilation, Job closure and trust-file fixture controls do not prove
authentication. The actual installed OpenSSH askpass path and original host
identity still require the canonical verifier with the admitted public receipt.
