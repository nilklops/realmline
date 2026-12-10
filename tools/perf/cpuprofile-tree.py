#!/usr/bin/env python3
"""Perf probe: inclusive time of the functions of a V8 .cpuprofile (client/scripts/perf-baseline.mjs writes one).
  tools/perf/cpuprofile-tree.py <file.cpuprofile> [min ms=40] [frames=<fps*seconds> to print ms per frame]
Prints, for every function whose inclusive time is over the minimum: inclusive ms, self ms, share of the non-idle
time, name and source line. Recursion is counted once (a node adds to a function only if no ancestor is that function)."""
import json, sys, collections
p = json.load(open(sys.argv[1])); mn = float(sys.argv[2]) if len(sys.argv) > 2 else 40
frames = float(sys.argv[3]) if len(sys.argv) > 3 else 0
nodes = {n['id']: n for n in p['nodes']}
parent = {}
for n in p['nodes']:
    for c in n.get('children', []): parent[c] = n['id']
selfms = collections.Counter()
for s, d in zip(p['samples'], p['timeDeltas']): selfms[s] += d / 1000
key = lambda n: (n['callFrame']['functionName'] or '(anonymous)', n['callFrame']['url'].split('/')[-1], n['callFrame']['lineNumber'])
incl = collections.Counter(); slf = collections.Counter()
for nid, ms in selfms.items():
    slf[key(nodes[nid])] += ms
    seen = set(); cur = nid
    while cur is not None:
        k = key(nodes[cur])
        if k not in seen: incl[k] += ms; seen.add(k)
        cur = parent.get(cur)
total = sum(selfms.values()); idle = sum(v for k, v in slf.items() if k[0] == '(idle)')
print(f'total {total:.0f} ms, idle {idle:.0f} ms, busy {total-idle:.0f} ms' + (f', {(total-idle)/frames:.2f} ms busy per frame' if frames else ''))
for k, v in incl.most_common():
    if v < mn: break
    per = f' {v/frames:6.2f} ms/frame' if frames else ''
    print(f'{v:8.0f} {slf[k]:8.0f} {100*v/(total-idle):5.1f}%{per}  {k[0]} {k[1]}:{k[2]}')
