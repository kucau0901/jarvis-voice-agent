# Browser image for Jarvis: linuxserver chromium ls68 plus the Debian unbound and shadow (passwd) security updates.
FROM lscr.io/linuxserver/chromium:45c7a9f0-ls68@sha256:0f71604e7104b8395c344dddbc7b2720f0e0a5f497a737f6f16e75cf55c3e913
USER root
RUN apt-get update \
 && apt-get install -y --only-upgrade libunbound8 passwd \
 && rm -rf /var/lib/apt/lists/* \
 && { dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libunbound8)" ge '1.26.3-0+deb13u1' || { echo "libunbound8 too old"; exit 1; }; } \
 && { dpkg --compare-versions "$(dpkg-query -W -f='${Version}' passwd)" ge '1:4.17.5-0+deb13u1' || { echo "passwd too old"; exit 1; }; }
