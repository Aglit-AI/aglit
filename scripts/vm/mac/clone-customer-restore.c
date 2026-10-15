/* Local factory-build tooling only. No path, credential, VM or signing input. */
#if !defined(__APPLE__) || !defined(__arm64__)
#error This fixed restore-image preparation tool requires Darwin arm64.
#endif

#include <sys/clonefile.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <errno.h>

#define SOURCE_FD 3
#define DIRECTORY_FD 4
#define TARGET_NAME "apple-restore.ipsw"
#define MAX_IMAGE_BYTES (UINT64_C(32) * 1024 * 1024 * 1024)

static int rejected(void) {
    fputs("Local restore-image clone rejected.\n", stderr);
    return 1;
}

static int same_source(const struct stat *a, const struct stat *b) {
    return a->st_dev == b->st_dev && a->st_ino == b->st_ino &&
        a->st_uid == b->st_uid && a->st_gid == b->st_gid &&
        a->st_mode == b->st_mode && a->st_nlink == b->st_nlink &&
        a->st_size == b->st_size &&
        a->st_mtimespec.tv_sec == b->st_mtimespec.tv_sec &&
        a->st_mtimespec.tv_nsec == b->st_mtimespec.tv_nsec &&
        a->st_ctimespec.tv_sec == b->st_ctimespec.tv_sec &&
        a->st_ctimespec.tv_nsec == b->st_ctimespec.tv_nsec;
}

static int same_directory(const struct stat *a, const struct stat *b) {
    return a->st_dev == b->st_dev && a->st_ino == b->st_ino &&
        a->st_uid == b->st_uid && a->st_gid == b->st_gid &&
        a->st_mode == b->st_mode && S_ISDIR(b->st_mode);
}

static int read_exact(int fd, unsigned char *bytes, size_t count, off_t offset) {
    size_t at = 0;
    while (at < count) {
        ssize_t got = pread(fd, bytes + at, count - at, offset + (off_t)at);
        if (got < 0 && errno == EINTR) continue;
        if (got <= 0) return 0;
        at += (size_t)got;
    }
    return 1;
}

static int readback_equal(int destination, off_t size) {
    unsigned char source[4096], target[4096];
    size_t count = size < (off_t)sizeof(source) ? (size_t)size : sizeof(source);
    if (!read_exact(SOURCE_FD, source, count, 0) ||
        !read_exact(destination, target, count, 0) || memcmp(source, target, count)) return 0;
    off_t tail = size - (off_t)count;
    return read_exact(SOURCE_FD, source, count, tail) &&
        read_exact(destination, target, count, tail) && !memcmp(source, target, count);
}

int main(int argc, char **argv) {
    (void)argv;
    uid_t owner = getuid();
    struct stat source, directory, after_source, after_directory, target, named;
    struct statfs source_volume, destination_volume;
    if (argc != 1 || owner == 0 || owner != geteuid() ||
        fstat(SOURCE_FD, &source) || fstat(DIRECTORY_FD, &directory) ||
        !S_ISREG(source.st_mode) || source.st_uid != owner || source.st_nlink != 1 ||
        (source.st_mode & 0022) || source.st_size <= 0 || (uint64_t)source.st_size > MAX_IMAGE_BYTES ||
        !S_ISDIR(directory.st_mode) || directory.st_uid != owner ||
        (directory.st_mode & 0777) != 0700 || source.st_dev != directory.st_dev ||
        (fcntl(SOURCE_FD, F_GETFL) & O_ACCMODE) != O_RDONLY ||
        (fcntl(DIRECTORY_FD, F_GETFL) & O_ACCMODE) != O_RDONLY ||
        fstatfs(SOURCE_FD, &source_volume) || fstatfs(DIRECTORY_FD, &destination_volume) ||
        strcmp(source_volume.f_fstypename, "apfs") || strcmp(destination_volume.f_fstypename, "apfs") ||
        memcmp(&source_volume.f_fsid, &destination_volume.f_fsid, sizeof(source_volume.f_fsid))) return rejected();

    /* The syscall requires an absent target and either clones atomically or fails.
     * There is deliberately no copyfile, stream copy, path source or retry. */
    if (fclonefileat(SOURCE_FD, DIRECTORY_FD, TARGET_NAME, CLONE_NOOWNERCOPY)) return rejected();
    int destination = openat(DIRECTORY_FD, TARGET_NAME, O_RDWR | O_NOFOLLOW | O_NONBLOCK);
    if (destination < 0) return rejected();
    int ok = !fchmod(destination, 0600) && !fstat(destination, &target) &&
        S_ISREG(target.st_mode) && target.st_uid == owner && target.st_nlink == 1 &&
        (target.st_mode & 0777) == 0600 && target.st_dev == source.st_dev &&
        target.st_ino != source.st_ino && target.st_size == source.st_size &&
        readback_equal(destination, source.st_size) &&
        !fsync(destination) && !fsync(DIRECTORY_FD) &&
        !fstat(SOURCE_FD, &after_source) && same_source(&source, &after_source) &&
        !fstat(DIRECTORY_FD, &after_directory) && same_directory(&directory, &after_directory) &&
        !fstatat(DIRECTORY_FD, TARGET_NAME, &named, AT_SYMLINK_NOFOLLOW) &&
        same_source(&target, &named);
    if (close(destination)) ok = 0;
    if (!ok) return rejected();
    return puts("apfs-restore-clone-v1") < 0 || fflush(stdout) ? rejected() : 0;
}
