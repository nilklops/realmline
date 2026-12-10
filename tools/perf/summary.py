#!/usr/bin/env python3
"""Perf probe: markdown tables from the result files.
  tools/perf/summary.py client <perf-baseline json>...      clash windows, quiet, crowd, toggles
  tools/perf/summary.py server <server-sample .perf.json>... tick split, messages by type, queues, allocations
  tools/perf/summary.py net <loadtest json>...              traffic per transport, latency, corrections
The same files before and after a fix give the same tables to put side by side."""
import json, sys, os

def f(v, n=1):
    return '–' if v is None else (f'{v:.{n}f}' if isinstance(v, float) else str(v))

def client(paths):
    for p in paths:
        d = json.load(open(p)); print(f"\n### {d.get('tag')} ({os.path.basename(p)}) — {d.get('backend')}, players {d.get('players')}")
        if d.get('empty'): print('empty rAF ms p50:', {k: v['p50'] for k, v in d['empty'].items() if v})
        if d.get('clash'):
            print('\n| window | bodies ≤40 m / ≤60 m (foes ≤40 m) | fps | frame ms p50 / p95 / p99 / max | >34 / >50 / >100 ms | CPU ms p50 / p95 / p99 | render ms | GPU ms p50 / p95 | GPU proc ms/frame | draw calls | triangles | programs |')
            print('|---|---|---|---|---|---|---|---|---|---|---|---|')
            ws = list(enumerate(d['clash'])) + ([('quiet', d['quiet'])] if d.get('quiet') else [])
            for i, w in ws:
                a = w['around']; fm = w['frameMs']; c = w['cpuMs']; g = w.get('gpuMs') or {}
                print(f"| {i} | {f(a['within40'])} / {f(a['within60'])} ({f(a['foes40'])}) | {f(w['fps'])} | {f(fm['p50'])} / {f(fm['p95'])} / {f(fm['p99'])} / {f(fm['max'])} | {w['over33']} / {w['over50']} / {w['over100']} of {fm['n']} | {f(c['p50'])} / {f(c['p95'])} / {f(c['p99'])} | {f(w['sections'].get('render', {}).get('mean'))} | {f(g.get('p50'))} / {f(g.get('p95'))} | {f((w.get('chromeMsPerFrame') or {}).get('gpu-process'))} | {f(w['drawCalls']['p50'])} | {w['triangles']['p50']/1e6:.2f} M | {f(w['info'].get('programs'))} |")
            print('\nsections, mean ms per frame over the clash windows:')
            acc = {}
            for w in d['clash']:
                for k, v in w['sections'].items(): acc[k] = acc.get(k, 0) + v['mean'] / len(d['clash'])
            print(', '.join(f'{k} {v:.2f}' for k, v in sorted(acc.items(), key=lambda x: -x[1]) if v >= 0.05))
            print('\n| window | snapshot ticks/s | datagrams/s | datagram bytes/s | entities per tick mean / max | JSON msgs/s | tick gap ms p50 / p95 / p99 / max | corrections >1 cm | input dgrams/s (bytes/s) |')
            print('|---|---|---|---|---|---|---|---|---|')
            for i, w in ws:
                n = w.get('net')
                if not n: continue
                e = n['entitiesPerSnapTick']; t = n['interTickArrivalMs']
                print(f"| {i} | {f(n['snapTicksPerSec'])} | {f(n['dgramsPerSec'])} | {f(n['dgramBytesPerSec'], 0)} | {f(e['mean'])} / {f(e['max'])} | {f(n['jsonPerSec'])} | {f(t['p50'])} / {f(t['p95'])} / {f(t['p99'])} / {f(t['max'])} | {n['corrections']['over1cm']} of {n['corrections']['n']} | {f(n['inputDgramsPerSec'])} ({f(n['inputBytesPerSec'], 0)}) |")
        if d.get('crowd'):
            print('\n| crowd bodies | fps | frame ms p50 | CPU ms p50 | render ms p50 | GPU ms p50 | GPU proc ms/frame | renderer proc ms/frame | draw calls | triangles |')
            print('|---|---|---|---|---|---|---|---|---|---|')
            for n, w in sorted(d['crowd'].items(), key=lambda x: int(x[0])):
                ch = w.get('chromeMsPerFrame') or {}
                print(f"| {n} | {f(w['fps'])} | {f(w['frame']['p50'])} | {f(w['cpu']['p50'])} | {f(w['sections'].get('render', {}).get('p50'))} | {f((w.get('gpu') or {}).get('p50'))} | {f(ch.get('gpu-process'))} | {f(ch.get('renderer'))} | {f(w['calls'])} | {w['tris']/1e6:.2f} M |")
        if d.get('toggles'):
            print('\n| toggle (mean of rounds) | fps | CPU ms p50 | render ms | GPU ms p50 | GPU proc ms/frame | draw calls | triangles |')
            print('|---|---|---|---|---|---|---|---|')
            for k, rs in d['toggles'].items():
                m = lambda key: (lambda v: sum(v) / len(v) if v else None)([r[key] for r in rs if r.get(key) is not None])
                print(f"| {k} | {f(m('fps'))} | {f(m('cpuP50'))} | {f(m('render'))} | {f(m('gpuP50'))} | {f(m('gpuProcMs'))} | {f(m('calls'), 0)} | {m('tris')/1e6:.2f} M |")
        if d.get('contextLostAtSec'): print(f"\nGL context lost at {d['contextLostAtSec']:.0f} s")
        if d.get('error'): print('error:', d['error'].splitlines()[0])

def server(paths):
    for p in paths:
        d = json.load(open(p)); s = d['stepMs']
        print(f"\n### {os.path.basename(p)} — {d['seconds']:.0f} s, {d['ticks']} ticks, sessions: {d['human']['clients']} real + {d['bot']['clients']} in-process bots")
        proc = p.replace('.perf.json', '.proc.json')
        if os.path.exists(proc):
            q = json.load(open(proc)); print(f"process: {q['cpuCores']:.2f} cores, RSS {q['rssMB']:.0f} MB; casts {q['castsPerSec']:.1f}/s, hits {q['hitsPerSec']:.1f}/s, kills {q['killsPerSec']:.2f}/s")
        print(f"tick ms: mean {s['mean']:.2f}, p50 {s['p50']:.2f}, p95 {s['p95']:.2f}, p99 {s['p99']:.2f}, max {s['max']:.2f}; over 16.7 ms {d['stepOver16ms']}, over 33.3 ms {d['stepOver33ms']}")
        print(f"allocations (whole process): {d['allocPerTickBytesObjects'][0]/1e6:.2f} MB and {d['allocPerTickBytesObjects'][1]:.0f} objects per tick, {d['gcCycles']} GC cycles")
        print('\n| tick phase | mean ms | p99 ms | max ms | share |\n|---|---|---|---|---|')
        for k, v in sorted(d['phasesMs'].items(), key=lambda x: -x[1]['mean']):
            print(f"| {k} | {v['mean']:.3f} | {v['p99']:.2f} | {v['max']:.2f} | {100*v['mean']/s['mean']:.0f} % |")
        for cls in ('human', 'bot'):
            c = d[cls]
            if not c['clients'] or not c.get('perClientPerSec'): continue
            pc = c['perClientPerSec']; e = c['snapEntities']
            print(f"\n{cls} sessions ({c['clients']}): down {pc['downBytes']:.0f} B/s and {pc['downMsgs']:.1f} msgs/s per client, up {pc['upBytes']:.0f} B/s and {pc['upMsgs']:.1f} msgs/s; entities per snapshot datagram mean {e['mean']:.1f}, p50 {e['p50']:.0f}, p95 {e['p95']:.0f}, max {e['max']:.0f}")
            print('\n| message | msgs/s per client | bytes/s per client | share of bytes | size mean / p95 / max |\n|---|---|---|---|---|')
            n = c['clients'] * d['seconds']
            for k, v in sorted(c['down'].items(), key=lambda x: -x[1]['bytes']):
                if v['bytes'] / c['downBytes'] < 0.004: continue
                print(f"| {k} | {v['n']/n:.2f} | {v['bytes']/n:.0f} | {100*v['bytes']/c['downBytes']:.1f} % | {v['size']['mean']:.0f} / {v['size']['p95']:.0f} / {v['size']['max']:.0f} |")
        q, dq = d['humanReliableQueueMaxPerTick'], d['humanDgramQueueMaxPerTick']
        print(f"\nreal sessions' send backlog per tick (max over sessions): reliable queue mean {q['mean']:.2f}, p99 {q['p99']:.0f}, max {q['max']:.0f} frames (kick at 8192); datagram queue max {dq['max']:.0f} (cap 8); datagrams dropped {d['humanDgramDrops']}")

def net(paths):
    for p in paths:
        d = json.load(open(p)); print(f"\n### {os.path.basename(p)} — {d['clients']} clients, {d['duration']}, rtt {d['rttMs']} ms, loss {d['loss']}")
        print(f"connected {d['connected']}, disconnects {d['disconnects']}; server tick p50 {d['serverTick']['p50Ms']:.2f} / p99 {d['serverTick']['p99Ms']:.2f} ms")
        print('\n| transport | clients | payload down B/s | payload up B/s | wire down B/s | wire up B/s |\n|---|---|---|---|---|---|')
        for k, v in d['traffic'].items(): print(f"| {k} | " + ' | '.join(f(x, 0) if isinstance(x, float) else str(x) for x in v.values()) + ' |')
        l = d['latency']
        print('\n| latency ms | n | p50 | p95 | p99 | max |\n|---|---|---|---|---|---|')
        for k in ('inputAckMs', 'ownCastMs', 'remoteCastNearMs', 'remoteCastFarMs'):
            v = l[k]; print(f"| {k} | {v['n']} | {v['p50']:.0f} | {v['p95']:.0f} | {v['p99']:.0f} | {v['max']:.0f} |")
        c = d['correction']; cs = d['correctionSteady']
        print(f"\nown-body corrections (m): all p50 {c['p50']:.3f}, p95 {c['p95']:.3f}, p99 {c['p99']:.3f}, max {c['max']:.2f} (n {c['n']}); steady p95 {cs['p95']:.3f}, p99 {cs['p99']:.3f}; over 1 cm {d['correctionsOver1cm']}")
        print(f"snapshots {d['snapshots']} (dropped by the injected loss {d['snapshotsDropped']}), snapshot bytes per client and second {d['snapBytesPerClientSec']:.0f}")
        v = d['visibleCoverage']; print(f"visible coverage (teammates within near_m seen in the last second): p5 {v['p5']:.2f}, p50 {v['p50']:.2f}, min {v['min']:.2f}, full {v['fullShare']:.2f}; teammates in range p50 {v['inRange']['p50']:.0f}, max {v['inRange']['max']:.0f}")

if __name__ == '__main__':
    {'client': client, 'server': server, 'net': net}[sys.argv[1]](sys.argv[2:])
