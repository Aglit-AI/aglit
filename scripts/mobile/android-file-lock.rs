// Compatibility for pinned Rust std versions without Android File locking.
// Keep the same advisory flock ownership and WouldBlock behavior as std.
use std::fs::{File, TryLockError};
use std::io;
use std::os::fd::AsRawFd;

unsafe extern "C" { fn flock(fd: i32, operation: i32) -> i32; }

fn apply(file: &File, operation: i32) -> io::Result<()> {
    loop {
        if unsafe { flock(file.as_raw_fd(), operation) } == 0 { return Ok(()); }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted { return Err(error); }
    }
}
fn attempt(file: &File, operation: i32) -> Result<(), TryLockError> {
    apply(file, operation | 4).map_err(|error| {
        if error.kind() == io::ErrorKind::WouldBlock { TryLockError::WouldBlock }
        else { TryLockError::Error(error) }
    })
}
pub fn lock(file: &File) -> io::Result<()> { apply(file, 2) }
pub fn lock_shared(file: &File) -> io::Result<()> { apply(file, 1) }
pub fn try_lock(file: &File) -> Result<(), TryLockError> { attempt(file, 2) }
pub fn try_lock_shared(file: &File) -> Result<(), TryLockError> { attempt(file, 1) }
pub fn unlock(file: &File) -> io::Result<()> { apply(file, 8) }
