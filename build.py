#!/usr/bin/env python3
"""Assemble index.html à partir de src/ (en-tête, moteur de calcul, application, installation)."""
import pathlib
s = pathlib.Path(__file__).parent / 'src'
esc = lambda t: t.replace('</script', '<\\/script')
html = (s / 'head.html').read_text() + esc((s / 'engine.js').read_text()) + '\n' + esc((s / 'app.js').read_text()) + '\n\n' + (s / 'pwa.js').read_text()
(pathlib.Path(__file__).parent / 'index.html').write_text(html)
print('index.html', len(html))
