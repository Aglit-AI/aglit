# Minimal Shell Container for LLM Terminal Sandboxing
# Based on Alpine Linux for minimal size and attack surface

FROM alpine:3.19

# Set up secure environment
WORKDIR /workspace
ENV HOME=/workspace
ENV PWD=/workspace

# Install only essential packages (keep default PATH for installation)
RUN apk add --no-cache bash coreutils grep findutils less tree file ncurses && rm -rf /var/cache/apk/*

# Create restricted command directory
RUN mkdir -p /usr/local/bin

# Create symlinks for allowed commands only
RUN ln -s /bin/ls /usr/local/bin/ls && ln -s /bin/cat /usr/local/bin/cat && ln -s /bin/grep /usr/local/bin/grep && ln -s /usr/bin/find /usr/local/bin/find && ln -s /bin/mkdir /usr/local/bin/mkdir && ln -s /bin/cp /usr/local/bin/cp && ln -s /bin/mv /usr/local/bin/mv && ln -s /bin/echo /usr/local/bin/echo && ln -s /bin/pwd /usr/local/bin/pwd && ln -s /bin/head /usr/local/bin/head && ln -s /bin/tail /usr/local/bin/tail && ln -s /usr/bin/wc /usr/local/bin/wc && ln -s /usr/bin/sort /usr/local/bin/sort && ln -s /usr/bin/uniq /usr/local/bin/uniq && ln -s /bin/touch /usr/local/bin/touch && ln -s /usr/bin/file /usr/local/bin/file && ln -s /bin/du /usr/local/bin/du && ln -s /bin/df /usr/local/bin/df && ln -s /usr/bin/tree /usr/local/bin/tree && ln -s /usr/bin/less /usr/local/bin/less && ln -s /bin/bash /usr/local/bin/bash && ln -s /bin/sleep /usr/local/bin/sleep

# Create non-root user for security BEFORE removing adduser
RUN adduser -D -s /bin/bash llmuser && chown -R llmuser:llmuser /workspace

# Remove dangerous commands (defense in depth)
RUN rm -f /bin/rm /usr/bin/curl /usr/bin/wget /usr/bin/git /usr/bin/ssh /usr/bin/scp /usr/bin/rsync /bin/su /usr/bin/sudo /usr/sbin/adduser /usr/bin/passwd /bin/mount /bin/umount 2>/dev/null || true

# Remove package managers and compilers
RUN rm -f /sbin/apk /usr/bin/gcc /usr/bin/g++ /usr/bin/make /usr/bin/cmake 2>/dev/null || true

# Remove write permissions from system directories (ignore read-only filesystem errors)
RUN chmod -R a-w /bin /usr/bin /usr/local/bin /lib /usr/lib 2>/dev/null || true

# Set restricted PATH and switch to non-root user
USER llmuser
ENV PATH=/usr/local/bin

# Default command keeps container alive
CMD ["sleep", "infinity"]