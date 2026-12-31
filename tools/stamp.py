#!/usr/bin/env python3
"""Give every script and stylesheet a version (a hash of its contents) so
phones and browsers load the newest code after each update instead of an old
cached copy. Run before committing: python3 tools/stamp.py

index.html gets ?v=… on the stylesheet and scripts, and an import map that
versions every ES module (js/*.js and the lazily loaded SDK)."""
import hashlib, json, pathlib, re

root = pathlib.Path(__file__).resolve().parent.parent
index = root / 'index.html'
h = lambda p: hashlib.sha1((root / p).read_bytes()).hexdigest()[:8]

modules = sorted(str(p.relative_to(root)) for p in (root / 'js').glob('*.js'))
modules.append('lib/anthropic-sdk.js')
imap = {'imports': {f'./{m}': f'./{m}?v={h(m)}' for m in modules}}
block = '<script type="importmap" id="versions">\n' + json.dumps(imap, indent=2) + '\n</script>'

s = index.read_text()
s = re.sub(r'<script type="importmap" id="versions">.*?</script>\n  ', '', s, flags=re.S)
for path in ['css/style.css', 'lib/vexflow-petaluma.js', 'lib/Tone.js', 'js/app.js']:
    s = re.sub(re.escape(path) + r'(\?v=[0-9a-f]+)?"', f'{path}?v={h(path)}"', s)
# The import map must come before the first module script.
s = s.replace('<script src="lib/vexflow-petaluma.js', block.replace('\n', '\n  ') + '\n  <script src="lib/vexflow-petaluma.js', 1)
index.write_text(s)
print('stamped', len(modules) + 4, 'files')
