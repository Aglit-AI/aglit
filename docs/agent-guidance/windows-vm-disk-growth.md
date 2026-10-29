# Windows mini computer disk growth

`p1_vm` accepts `status` and `resize` with `disk_gb` (64–1024 decimal GB).
The tool and Host resource controls share the original native Windows custody
and its exclusive operation guard. No guest request can supply a VM selector,
host, image, or filesystem path. CPU and memory retain their existing controls.

Resize queues one durable request for the enrolled original VM. It captures the
VHDX identifier and Windows boot disk/OS partition geometry. A full shutdown and
start applies growth; suspension/resume leaves the request pending. OpenVMM uses
the inbox Windows virtual-disk API without installing Hyper-V or attaching the
disk. Resizing supports only OpenVMM, admits only dynamic VHDX disks and preserves
the original disk identifier. The Hyper-V backend has been removed. Retired
Hyper-V profiles fail explicitly and retain their original VM files.

After enrollment reconnects, the guest rechecks its enrollment, hardware, SID,
disk identity and OS partition before extending C: through Windows Storage
cmdlets. The OS partition must be the final partition of the boot GPT disk.
Trailing Recovery partitions are preserved and make this operation unavailable;
the implementation never moves, deletes, or formats partitions. A native host
capability alone does not qualify the guest partition layout. Status checks the
guest capability once per start; queue admission rechecks it before writing a
request. A trailing Recovery partition keeps `canResize` false.

`pendingDiskGB` remains visible until the virtual capacity and usable OS partition
have both been read back. A lost native response is reconciled against the exact
target and original identifier on the next full start. A guest extension can be
retried after rechecking identity and capacity. Uncertain or changed disk state
fails closed with the durable request retained. An accepted tool request reports
admission, not completion. Inspect `p1_vm status` after restarting.

Validation must exercise a configured original development VM through queue,
shutdown/start, guest volume growth and final status. Do not qualify this feature
from compilation, a blank VHDX check, Host health, or installer signing alone.
