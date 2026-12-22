# Compares two recordings made by check.js:  python3 -I compare.py before.json after.json
import json, sys
a, b = (json.load(open(p)) for p in sys.argv[1:3])
print('errors:', a['errors'], b['errors'])
total = 0
for name in a['states']:
    x = {e[0]: e[1:] for e in a['states'][name]}; y = {e[0]: e[1:] for e in b['states'].get(name, [])}
    diff = sorted(k for k in set(x) | set(y) if x.get(k) != y.get(k))
    total += len(diff)
    if diff: print(f'{name}: {len(diff)} of {len(x)} differ, e.g. {diff[0][-100:]}')
print('screens:', len(a['states']), 'differences:', total)
