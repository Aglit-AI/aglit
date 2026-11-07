#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <sys/prctl.h>
#include <unistd.h>

/* Every admitted command owns a process group, including its background jobs. */
int main(int argc, char **argv) {
  if (argc < 2 || setpgid(0, 0) != 0 || prctl(PR_SET_PDEATHSIG, SIGKILL) != 0) return 126;
  if (getppid() == 1) return 126;
  printf("AGLIT_PROCESS_GROUP=%d\n", getpid());
  fflush(stdout);
  execv(argv[1], argv + 1);
  perror("Could not start the native computer command");
  return errno == ENOENT ? 127 : 126;
}
