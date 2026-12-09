# Common install failures

| Signal | Likely cause | What to report |
| --- | --- | --- |
| `EACCES` writing `node_modules` or the cache | Wrong owner or a sandbox without write access | Path and owner; do not retry with sudo |
| `ENOTFOUND`, `ETIMEDOUT`, `getaddrinfo` | Network closed or registry unreachable | The host; the person must allow it or install elsewhere |
| `ERESOLVE` peer dependency conflict | Version ranges disagree | The conflicting packages; never use `--force` or `--legacy-peer-deps` unprompted |
| `EBADENGINE` or unsupported Node | Node older than `engines` | Required and found versions |
| Browser download fails | CDN blocked or disk full | The browser and the download host |
| Missing system libraries on Linux | Needs `--with-deps` (root) | The exact command for the person to run |
