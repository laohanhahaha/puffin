"""Scripted docker CLI. Records argument boundaries without reading host credentials."""
import json
import os
import sys
from pathlib import Path


def main(argv):
    with open(os.environ['PUFFIN_FAKE_DOCKER_LOG'], 'a', encoding='utf8') as log:
        log.write(json.dumps(argv) + '\n')
    script = json.loads(Path(os.environ['PUFFIN_FAKE_DOCKER_SCENARIO']).read_bytes())
    step = argv[0]
    if step == 'exec':
        step = 'agent' if '-i' in argv else 'setup' if '0:0' in argv else 'probe'
    result = script.get(step, {})
    code = result.get('code', 0)
    if step == 'run' and not code:
        Path(argv[argv.index('--cidfile') + 1]).write_text('a' * 64, encoding='ascii')
    print(result.get('stdout', '{}' if step == 'inspect' else ''))
    return code


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:] or json.loads(os.environ['PUFFIN_DOCKER_ARGV'])))
