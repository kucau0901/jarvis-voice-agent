# Jarvis's workshop: where a background job may run code and make files.
#
# It has no network (docker-compose.yml), so all it will ever have is put in
# here, from Debian's own signed packages, except pypdf, soupsieve and
# WeasyPrint: Debian 12's are too old for their security fixes, so they come
# from PyPI, by a pip that is purged again before the image is finished. No
# compiler, no package manager for a language, nothing that runs as somebody
# else. Debian's matplotlib asks, by way of scipy, for a whole C++ compiler
# that nothing here runs with: it is taken out again, with everything there
# only to build by. soupsieve 4 says it wants Python 3.11.5 and Debian 12 has
# 3.11.2: it is installed anyway, and the build checks bs4 selects with it.
FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends \
      python3 python3-pandas python3-openpyxl python3-docx python3-reportlab \
      python3-matplotlib python3-pil python3-markdown python3-jinja2 python3-bs4 python3-lxml python3-yaml \
      python3-cffi libpango-1.0-0 libpangoft2-1.0-0 libharfbuzz-subset0 libffi8 libjpeg62-turbo libopenjp2-7 shared-mime-info \
      python3-pip \
      pandoc poppler-utils qpdf hugo \
      jq ripgrep zip unzip sqlite3 file fonts-dejavu-core fonts-noto-core tini \
 && pip3 install --break-system-packages --no-cache-dir 'pypdf>=6.21.4' 'weasyprint>=70.0' \
 && pip3 install --break-system-packages --no-cache-dir --ignore-requires-python --no-deps 'soupsieve>=4.0.0' \
 && apt-get purge -y --auto-remove python3-pip \
 && dpkg-query -W -f '${binary:Package}\n' | grep -E -- '-dev(:|$)|^(gcc|g\+\+|cpp|binutils|python3-pythran)' | grep -v -- '-base' | xargs dpkg --purge --force-depends \
 && dpkg --purge --force-depends python3-soupsieve \
 && { dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libtiff6)" ge '4.5.0-6+deb12u5' || { echo "libtiff6 too old"; exit 1; }; } \
 && for p in python3-pypdf python3-soupsieve weasyprint python3-pip python3-wheel; do \
      { ! dpkg-query -W -f='${db:Status-Abbrev}' "$p" 2>/dev/null | grep -q '^ii'; } || { echo "$p is installed"; exit 1; }; \
    done \
 && { { hash -r; ! command -v pip3 && ! command -v pip && ! python3 -c 'import pip' 2>/dev/null; } >/dev/null || { echo "pip is still here"; exit 1; }; } \
 && python3 -c 'import bs4, pypdf, soupsieve, weasyprint; v = lambda m: tuple(int(x) for x in m.__version__.split(".")[:3]); assert v(pypdf) >= (6, 21, 4), pypdf.__version__; assert v(soupsieve) >= (4, 0, 0), soupsieve.__version__; assert v(weasyprint) >= (70, 0), weasyprint.__version__; assert [p.text for p in bs4.BeautifulSoup("<p class=\"a\">hi</p>", "html.parser").select("p.a")] == ["hi"]; assert weasyprint.HTML(string="<p>hi</p>").write_pdf().startswith(b"%PDF")' \
 && rm -rf /var/lib/apt/lists/* /var/cache/apt/* /root/.cache/pip \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn* /opt/yarn* \
 && find / -xdev -perm /6000 -type f -exec chmod a-s {} + \
 && mkdir -p /work /run/workshop /sites /run/sites \
 && chown 1000:1000 /sites /run/sites
COPY runner.mjs files.mjs door.mjs sites.mjs /opt/workshop/
# The first process reads the end of every one left without a parent: otherwise they count against a job's own for ever.
ENTRYPOINT ["tini", "--"]
CMD ["node", "/opt/workshop/runner.mjs"]
