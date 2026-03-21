"""
Real-time Monitoring Data Stream — Test Script

Polls /api/nodes every 2 seconds for 5 samples and prints a live summary.
Aligned to SERVER_PORT = 5000 (set in app.py).

Usage:
    python monitoring_test.py [--host 127.0.0.1] [--port 5000] [--samples 5]
"""

import urllib.request
import urllib.error
import json
import time
import argparse
import sys

# ── CLI args ──────────────────────────────────────────────────────────────────

parser = argparse.ArgumentParser(description='Monitoring stream test')
parser.add_argument('--host',    default='127.0.0.1', help='Server host')
parser.add_argument('--port',    default=5003, type=int, help='Server port')
parser.add_argument('--samples', default=5,    type=int, help='Number of samples')
parser.add_argument('--interval',default=2.0,  type=float, help='Seconds between samples')
args = parser.parse_args()

BASE_URL = f"http://{args.host}:{args.port}"

# ── helpers ───────────────────────────────────────────────────────────────────

def fetch_json(path: str) -> dict | list | None:
    url = f"{BASE_URL}{path}"
    try:
        with urllib.request.urlopen(url, timeout=5) as resp:
            return json.loads(resp.read().decode())
    except urllib.error.URLError as e:
        print(f"  ✗ Connection error: {e.reason}")
        print(f"    Is the server running at {BASE_URL}?")
        sys.exit(1)
    except Exception as e:
        print(f"  ✗ Request failed: {e}")
        return None


def risk_bar(score: float, width: int = 20) -> str:
    filled = int(score * width)
    bar    = '█' * filled + '░' * (width - filled)
    colour = '🔴' if score > 0.85 else '🟡' if score > 0.65 else '🟢'
    return f"{colour} [{bar}] {score:.2f}"


def alert_badge(node: dict) -> str:
    if node.get('escalation_required'):
        return '🚨 ESCALATED'
    if node.get('alert_count', 0) > 0:
        return f"⚠️  alerts={node['alert_count']}"
    return '✅ healthy'


# ── connectivity check ────────────────────────────────────────────────────────

print(f"\nConnecting to {BASE_URL} ...")
health = fetch_json('/api/health')
if health:
    k8s  = health.get('kubernetes', 'unknown')
    mode = health.get('monitoring', 'unknown')
    print(f"  Server status : {health.get('status', 'unknown')}")
    print(f"  Kubernetes    : {k8s}")
    print(f"  Monitoring    : {mode}")
    print(f"  Demo nodes    : {health.get('nodes_demo', '?')}")
    print(f"  Agent nodes   : {health.get('nodes_agents', '?')}")

# ── stats snapshot ────────────────────────────────────────────────────────────

stats = fetch_json('/api/stats')
if stats:
    print(f"\nSystem stats:")
    print(f"  Nodes monitored : {stats.get('nodes_monitored', '?')}")
    print(f"  Spare nodes     : {stats.get('spare_nodes', '?')}")
    print(f"  Risks detected  : {stats.get('risks_detected', '?')}")
    print(f"  Workloads moved : {stats.get('workloads_moved', '?')}")

# ── live node stream ──────────────────────────────────────────────────────────

print(f"\nReal-time Node Data Stream ({args.samples} samples, {args.interval}s apart):")
print("=" * 78)

for i in range(args.samples):
    nodes = fetch_json('/api/nodes')
    if not nodes:
        print(f"  Sample {i+1}: no data returned")
        time.sleep(args.interval)
        continue

    ts = time.strftime('%H:%M:%S')
    print(f"\nSample {i+1}/{args.samples}  [{ts}]  — {len(nodes)} nodes")
    print(f"  {'Node':<14} {'CPU':>6} {'Mem':>6} {'Temp':>6}  Risk           Status")
    print(f"  {'-'*14} {'-'*6} {'-'*6} {'-'*6}  {'-'*22} {'-'*14}")

    for node in sorted(nodes, key=lambda n: n.get('node_id', '')):
        name      = node.get('node_name', node.get('node_id', '?'))
        cpu       = node.get('cpu_usage', 0)
        mem       = node.get('memory_usage', 0)
        temp      = node.get('temperature', 0)
        risk      = node.get('risk_score', 0)
        is_spare  = node.get('is_spare', False)
        badge     = '(spare)' if is_spare else alert_badge(node)
        sc        = node.get('sustained_cycles', 0)
        sc_str    = f' sc={sc}' if sc > 0 else ''

        print(
            f"  {name:<14} {cpu:>5.1f}% {mem:>5.1f}% {temp:>5.1f}°  "
            f"{risk_bar(risk, 14)}  {badge}{sc_str}"
        )

    if i < args.samples - 1:
        time.sleep(args.interval)

# ── recent events ─────────────────────────────────────────────────────────────

print("\n" + "=" * 78)
events = fetch_json('/api/events')
if events:
    recent = events[-5:]
    print(f"\nLast {len(recent)} events:")
    for ev in reversed(recent):
        etype = ev.get('type', '?').upper()
        title = ev.get('title', '')
        node  = ev.get('nodeId', '')
        ninfo = f" [{node}]" if node else ''
        print(f"  [{etype:<12}]{ninfo} {title}")

# ── summary ───────────────────────────────────────────────────────────────────

print("\n" + "=" * 78)
print("✓ MONITORING ACTIVE — data updates every 3 seconds server-side")
print(f"✓ Frontend polling  — visit {BASE_URL} for the live dashboard")
print()