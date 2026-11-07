#define _GNU_SOURCE
#include <arpa/inet.h>
#include <dlfcn.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>

/* Convenience routing, not a security sandbox. Each workspace's conventional
 * port 8000 maps to its own host port. All other ports retain native behavior. */
static int mapped(const struct sockaddr *address, socklen_t size, struct sockaddr_storage *copy) {
  const char *value = getenv("AGLIT_COMPUTER_PORT");
  if (!value || !address || size > sizeof(*copy)) return 0;
  long port = strtol(value, NULL, 10);
  if (port < 1024 || port > 65535) return 0;
  memcpy(copy, address, size);
  if (address->sa_family == AF_INET && size >= sizeof(struct sockaddr_in)) {
    struct sockaddr_in *a = (struct sockaddr_in *)copy;
    if (ntohs(a->sin_port) != 8000) return 0;
    a->sin_port = htons((unsigned short)port);
    a->sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    return 1;
  }
  if (address->sa_family == AF_INET6 && size >= sizeof(struct sockaddr_in6)) {
    struct sockaddr_in6 *a = (struct sockaddr_in6 *)copy;
    if (ntohs(a->sin6_port) != 8000) return 0;
    a->sin6_port = htons((unsigned short)port);
    a->sin6_addr = in6addr_loopback;
    return 1;
  }
  return 0;
}
int bind(int fd, const struct sockaddr *address, socklen_t size) {
  static int (*real_bind)(int, const struct sockaddr *, socklen_t);
  if (!real_bind) real_bind = dlsym(RTLD_NEXT, "bind");
  struct sockaddr_storage copy;
  return real_bind(fd, mapped(address, size, &copy) ? (struct sockaddr *)&copy : address, size);
}
int connect(int fd, const struct sockaddr *address, socklen_t size) {
  static int (*real_connect)(int, const struct sockaddr *, socklen_t);
  if (!real_connect) real_connect = dlsym(RTLD_NEXT, "connect");
  struct sockaddr_storage copy;
  /* Only redirect local clients; external port 8000 remains unchanged. */
  int local = address && ((address->sa_family == AF_INET && size >= sizeof(struct sockaddr_in) &&
    (ntohl(((const struct sockaddr_in *)address)->sin_addr.s_addr) >> 24) == 127) ||
    (address->sa_family == AF_INET6 && size >= sizeof(struct sockaddr_in6) &&
    IN6_IS_ADDR_LOOPBACK(&((const struct sockaddr_in6 *)address)->sin6_addr)));
  return real_connect(fd, local && mapped(address, size, &copy) ? (struct sockaddr *)&copy : address, size);
}
