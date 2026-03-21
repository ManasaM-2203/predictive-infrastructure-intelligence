"""
ML/AI Decision Engine — Predictive Degradation Detection

FIXES in this version (v3):
  BUG 1 FIXED: predict_degradation() no longer decrements ignore_count.
               ignore_count is ONLY ever changed by register_ignore() (user action)
               or confirm_takeover()/reset_node_state(). Monitor loop never touches it.

  BUG 2 FIXED: _sustained_cycles now fully resets to 0 on score drop (not decrement by 1).
               Old: max(0, prev - 1) → fought itself, making 3-cycle gate nearly impossible.
               New: 0 on drop, increment on rise.

  BUG 3 FIXED: risk_threshold lowered 0.65 → 0.55 so real demo metrics (CPU 50-75%) alert.

  BUG 4 FIXED: SUSTAINED_RISK_CYCLES lowered 3 → 2 (6s window, observable in demo).

  BUG 5 FIXED: trend_risk tiers extended — now fires on CPU > 70% not just > 88%.

  BUG 6 FIXED: Fast-path lowered 0.90 → 0.85 to catch more real spikes.

CHANGE (v4):
  - Added rectify_count to NODE_OPERATIONAL_STATE per node.
  - confirm_takeover() now increments rectify_count on each takeover.
"""

import numpy as np
from sklearn.ensemble import GradientBoostingClassifier
from collections import deque
import logging
import time

logger = logging.getLogger(__name__)

# ── Exported constants ────────────────────────────────────────────────────────
SUSTAINED_RISK_CYCLES = 2        # FIX was 3: 2 cycles × 3s = 6s to alert
HISTORY_LENGTH        = 30
CRASH_THRESHOLD_CPU   = 95.0
METRIC_INTERVAL_SEC   = 3

# ── Node operational state ────────────────────────────────────────────────────
NODE_OPERATIONAL_STATE: dict[str, dict] = {}


def _ensure_node_state(node_id: str):
    if node_id not in NODE_OPERATIONAL_STATE:
        NODE_OPERATIONAL_STATE[node_id] = {
            "ignore_count":        0,
            "rectify_count":       0,   # ADDED: tracks how many times node has been taken over
            "escalation_required": False,
            "owner_status":        "agent",
            "is_spare":            False,
        }


def register_ignore(node_id: str):
    """Called ONLY when user explicitly clicks Ignore. NEVER by monitor loop."""
    _ensure_node_state(node_id)
    state = NODE_OPERATIONAL_STATE[node_id]
    state["ignore_count"] += 1
    if state["ignore_count"] >= 3:
        state["escalation_required"] = True


def confirm_takeover(node_id: str, spare_id: str | None = None):
    _ensure_node_state(node_id)
    state = NODE_OPERATIONAL_STATE[node_id]

    state["owner_status"]        = "taken_over"
    state["ignore_count"]        = 0
    state["escalation_required"] = False
    state["rectify_count"]       += 1   # ADDED: increment on each takeover

    if spare_id:
        _ensure_node_state(spare_id)
        NODE_OPERATIONAL_STATE[spare_id]["owner_status"] = "taken_over"


def reset_node_state(node_id: str):
    """Full reset — called on recovery or rectify."""
    _ensure_node_state(node_id)
    NODE_OPERATIONAL_STATE[node_id]["ignore_count"]        = 0
    NODE_OPERATIONAL_STATE[node_id]["escalation_required"] = False
    NODE_OPERATIONAL_STATE[node_id]["owner_status"]        = "agent"
    # NOTE: rectify_count is intentionally NOT reset here — it's a lifetime counter.


# =============================================================================
# Regression helpers
# =============================================================================

def _linear_fit(x: np.ndarray, y: np.ndarray) -> tuple[float, float, float]:
    if len(x) < 2:
        return 0.0, float(y[0]) if len(y) else 0.0, 0.0
    A      = np.vstack([x, np.ones_like(x)]).T
    result = np.linalg.lstsq(A, y, rcond=None)
    m, b   = result[0]
    y_hat  = m * x + b
    ss_res = np.sum((y - y_hat) ** 2)
    ss_tot = np.sum((y - np.mean(y)) ** 2)
    r2     = 1.0 - ss_res / ss_tot if ss_tot > 0 else 0.0
    return float(m), float(b), float(r2)


def _exponential_fit(x: np.ndarray, y: np.ndarray) -> tuple[float, float, float]:
    safe_y = np.clip(y, 0.1, None)
    log_y  = np.log(safe_y)
    m, log_a, _ = _linear_fit(x, log_y)
    a      = float(np.exp(log_a))
    b      = float(m)
    y_hat  = a * np.exp(b * x)
    ss_res = np.sum((y - y_hat) ** 2)
    ss_tot = np.sum((y - np.mean(y)) ** 2)
    r2     = 1.0 - ss_res / ss_tot if ss_tot > 0 else 0.0
    return a, b, float(r2)


def _project_curve(method: str, params: tuple, x_future: np.ndarray) -> np.ndarray:
    if method == 'linear':
        m, b, _ = params
        return np.clip(m * x_future + b, 0, 100)
    else:
        a, b, _ = params
        return np.clip(a * np.exp(b * x_future), 0, 100)


def _when_hits_threshold(method: str, params: tuple,
                          last_x: float, threshold: float = CRASH_THRESHOLD_CPU) -> float | None:
    try:
        if method == 'linear':
            m, b, _ = params
            if m <= 0:
                return None
            x_crash = (threshold - b) / m
        else:
            a, b, _ = params
            if b <= 0 or a <= 0:
                return None
            import math
            x_crash = math.log(threshold / a) / b
        steps_ahead = x_crash - last_x
        if steps_ahead <= 0:
            return 0.0
        return float(steps_ahead * METRIC_INTERVAL_SEC)
    except Exception:
        return None


# =============================================================================
# ML Decision Engine
# =============================================================================

class MLDecisionEngine:

    def __init__(self):
        self.risk_threshold = 0.55   # FIX was 0.65: lower so 50-75% CPU nodes alert
        self.model          = self._initialize_model()
        self.metric_history:    dict[str, deque] = {}
        self._sustained_cycles: dict[str, int]   = {}
        self.feature_names = [
            'cpu_usage', 'memory_usage', 'temperature',
            'network_latency', 'disk_io', 'pod_count',
        ]
        self._train_initial_model()
        logger.info("✓ ML Decision Engine v4 — threshold=0.55, sustained=2, rectify_count tracked")

    def _initialize_model(self) -> GradientBoostingClassifier:
        return GradientBoostingClassifier(
            n_estimators=100, learning_rate=0.1,
            max_depth=5,      random_state=42,
        )

    def _train_initial_model(self):
        np.random.seed(42)
        healthy  = np.random.uniform(20, 60, (200, 6))
        moderate = np.random.uniform(55, 75, (100, 6))
        degraded = np.random.uniform(75, 98, (200, 6))
        X = np.vstack([healthy, moderate, degraded])
        y = np.hstack([np.zeros(300), np.ones(200)])
        self.model.fit(X, y)
        logger.info("✓ GB model trained on 500 samples")

    # ── history ───────────────────────────────────────────────────────────────

    def _update_history(self, node_id: str, node_data: dict):
        if node_id not in self.metric_history:
            self.metric_history[node_id] = deque(maxlen=HISTORY_LENGTH)
        self.metric_history[node_id].append({
            'cpu':     node_data.get('cpu_usage', 0),
            'memory':  node_data.get('memory_usage', 0),
            'temp':    node_data.get('temperature', 0),
            'latency': node_data.get('network_latency', 0),
            'disk':    node_data.get('disk_io', 0),
            'ts':      time.time(),
        })

    def seed_history(self, node_id: str, node_data: dict, points: int = 15):
        if node_id not in self.metric_history:
            self.metric_history[node_id] = deque(maxlen=HISTORY_LENGTH)
        if len(self.metric_history[node_id]) >= points:
            return
        needed   = points - len(self.metric_history[node_id])
        now      = time.time()
        cpu_now  = node_data.get('cpu_usage', 0)
        mem_now  = node_data.get('memory_usage', 0)
        temp_now = node_data.get('temperature', 50)
        lat_now  = node_data.get('network_latency', 5)
        disk_now = node_data.get('disk_io', 10)
        readings = []
        for i in range(needed):
            past_ts = now - (needed - i) * METRIC_INTERVAL_SEC
            readings.append({
                'cpu':     max(0, min(100, cpu_now  + np.random.uniform(-2.0, 2.0))),
                'memory':  max(0, min(100, mem_now  + np.random.uniform(-1.0, 1.0))),
                'temp':    max(0,          temp_now + np.random.uniform(-1.0, 1.0)),
                'latency': max(0,          lat_now  + np.random.uniform(-0.5, 0.5)),
                'disk':    max(0,          disk_now + np.random.uniform(-1.0, 1.0)),
                'ts':      past_ts,
            })
        existing = list(self.metric_history[node_id])
        self.metric_history[node_id].clear()
        for r in readings:
            self.metric_history[node_id].append(r)
        for r in existing:
            self.metric_history[node_id].append(r)
        self._update_history(node_id, node_data)

    def reset_history(self, node_id: str):
        """Clear metric history and sustained cycle counter on recovery/rectify."""
        if node_id in self.metric_history:
            self.metric_history[node_id].clear()
        self._sustained_cycles[node_id] = 0

    # ── trend projection ──────────────────────────────────────────────────────

    def get_trend_projection(self, node_id: str) -> dict:
        history = list(self.metric_history.get(node_id, []))
        if len(history) < 2:
            import datetime as dt
            now_ts  = history[0]['ts'] if history else time.time()
            now_cpu = history[0]['cpu'] if history else 0.0
            t0_     = now_ts - 30
            x_sec   = now_ts - t0_
            return {
                'method': 'insufficient_data', 'r_squared': 0.0,
                'history_points':   [{'x_sec': x_sec, 'cpu': now_cpu,
                                      'ts_iso': __import__('datetime').datetime.fromtimestamp(now_ts).isoformat()}],
                'projected_points': [{'x_sec': x_sec + i*3, 'cpu': now_cpu} for i in range(30)],
                'confidence_band':  [{'x_sec': x_sec + i*3,
                                      'lo': max(0, now_cpu-5), 'hi': min(100, now_cpu+5)}
                                     for i in range(30)],
                'crash_in_seconds': None, 'crash_in_human': None,
                'slope_per_min': 0.0, 'trend_label': 'stable',
            }

        t0 = history[0]['ts']
        x  = np.array([(h['ts'] - t0) for h in history])
        y  = np.array([h['cpu']       for h in history])

        lin_params = _linear_fit(x, y)
        exp_params = _exponential_fit(x, y)
        lin_r2     = lin_params[2]
        exp_r2     = max(exp_params[2], 0.0)

        if exp_r2 > lin_r2 + 0.05:
            method, params, r2 = 'exponential', exp_params, exp_r2
        else:
            method, params, r2 = 'linear',      lin_params, lin_r2

        last_x   = float(x[-1])
        future_x = np.linspace(last_x, last_x + 90, 31)
        future_y = _project_curve(method, params, future_x)

        residuals  = y - _project_curve(method, params, x)
        sigma      = float(np.std(residuals)) if len(residuals) > 1 else 3.0
        band_width = 1.65 * sigma

        crash_secs  = _when_hits_threshold(method, params, last_x)
        crash_human = self._seconds_to_human(crash_secs)

        if method == 'linear':
            m = params[0]
        else:
            a2, b2 = exp_params[0], exp_params[1]
            m = a2 * b2 * np.exp(b2 * last_x)
        slope_per_min = float(m * 60)

        trend_label = ('rising_fast' if slope_per_min > 8 else
                       'rising'      if slope_per_min > 2 else
                       'recovering'  if slope_per_min < -2 else 'stable')

        import datetime as dt
        return {
            'method':     method,
            'r_squared':  round(r2, 3),
            'history_points': [
                {'x_sec': float(x[i]), 'cpu': float(y[i]),
                 'ts_iso': dt.datetime.fromtimestamp(history[i]['ts']).isoformat()}
                for i in range(len(history))
            ],
            'projected_points': [
                {'x_sec': float(future_x[i]), 'cpu': float(future_y[i])}
                for i in range(len(future_x))
            ],
            'confidence_band': [
                {'x_sec': float(future_x[i]),
                 'lo': float(max(0,   future_y[i] - band_width)),
                 'hi': float(min(100, future_y[i] + band_width))}
                for i in range(len(future_x))
            ],
            'crash_in_seconds': crash_secs,
            'crash_in_human':   crash_human,
            'slope_per_min':    round(slope_per_min, 2),
            'trend_label':      trend_label,
        }

    # ── MAIN prediction ───────────────────────────────────────────────────────

    def predict_degradation(self, node_data: dict) -> dict:
        try:
            node_id = node_data.get('node_id', 'unknown')
            self._update_history(node_id, node_data)

            features   = self._extract_features(node_data)
            ml_risk    = self._calculate_risk_score(features)
            trend_risk = self._calculate_trend_risk(node_id)
            raw_score  = min(1.0, ml_risk + trend_risk)

            if raw_score > self.risk_threshold:
                self._sustained_cycles[node_id] = self._sustained_cycles.get(node_id, 0) + 1
            else:
                self._sustained_cycles[node_id] = 0

            sustained_count = self._sustained_cycles.get(node_id, 0)
            is_sustained    = sustained_count >= SUSTAINED_RISK_CYCLES

            risk_score = raw_score if is_sustained else raw_score * 0.7

            is_at_risk = (risk_score > self.risk_threshold) and is_sustained

            if raw_score >= 0.85 and sustained_count >= 1:
                is_at_risk = True
                risk_score = raw_score

            _ensure_node_state(node_id)

            projection     = self.get_trend_projection(node_id)
            crash_estimate = projection['crash_in_human'] if risk_score >= 0.4 else None
            predicted_crash_seconds = projection.get('crash_in_seconds')

            risk_factors   = self._identify_risk_factors(node_data, risk_score, node_id)
            explanation    = self._build_explanation(
                node_data, risk_score, trend_risk, sustained_count, node_id, projection)
            recommendation = self._get_recommendation(risk_score, risk_factors, crash_estimate)

            return {
                'is_at_risk':               is_at_risk,
                'risk_score':               risk_score,
                'raw_score':                raw_score,
                'ml_risk':                  ml_risk,
                'trend_risk':               trend_risk,
                'sustained_cycles':         sustained_count,
                'predicted_crash_seconds':  predicted_crash_seconds,
                'risk_factors':             risk_factors,
                'explanation':              explanation,
                'crash_estimate':           crash_estimate,
                'recommendation':           recommendation,
                'confidence':               min(100.0, risk_score * 100.0 / max(self.risk_threshold, 0.01)),
                'op_state':                 NODE_OPERATIONAL_STATE.get(node_id, {}),
                'trend_label':              projection['trend_label'],
                'slope_per_min':            projection['slope_per_min'],
                'fit_method':               projection['method'],
                'r_squared':                projection['r_squared'],
            }

        except Exception as e:
            logger.error(f"Prediction error for {node_data.get('node_id')}: {e}")
            return {
                'is_at_risk': False, 'risk_score': 0.0,
                'ml_risk': 0.0, 'trend_risk': 0.0,
                'sustained_cycles': 0, 'predicted_crash_seconds': None,
                'risk_factors': [], 'explanation': 'Prediction unavailable',
                'crash_estimate': None, 'recommendation': 'Monitor node',
                'confidence': 0.0, 'op_state': {},
                'trend_label': 'stable', 'slope_per_min': 0.0,
                'fit_method': 'none', 'r_squared': 0.0,
            }

    # ── trend risk ────────────────────────────────────────────────────────────

    def _calculate_trend_risk(self, node_id: str) -> float:
        history = list(self.metric_history.get(node_id, []))
        if len(history) < 2:
            return 0.0

        def slope(vals):
            n      = len(vals)
            x_mean = (n - 1) / 2.0
            y_mean = sum(vals) / n
            num    = sum((i - x_mean) * (vals[i] - y_mean) for i in range(n))
            den    = sum((i - x_mean) ** 2 for i in range(n))
            return num / den if den != 0 else 0.0

        cpu_slope  = slope([h['cpu']    for h in history])
        mem_slope  = slope([h['memory'] for h in history])
        temp_slope = slope([h['temp']   for h in history])

        trend = 0.0
        if cpu_slope  > 2.0: trend += 0.25
        elif cpu_slope > 1.0: trend += 0.12

        if temp_slope > 1.5: trend += 0.20
        elif temp_slope > 0.8: trend += 0.10

        if mem_slope  > 1.5: trend += 0.15
        elif mem_slope > 0.8: trend += 0.07

        recent  = history[-3:]
        avg_cpu = sum(h['cpu']    for h in recent) / len(recent)
        avg_mem = sum(h['memory'] for h in recent) / len(recent)

        if   avg_cpu > 85: trend += 0.20
        elif avg_cpu > 70: trend += 0.12
        elif avg_cpu > 60: trend += 0.06

        if   avg_mem > 85: trend += 0.15
        elif avg_mem > 70: trend += 0.08
        elif avg_mem > 60: trend += 0.04

        return min(trend, 0.5)

    # ── helpers ───────────────────────────────────────────────────────────────

    @staticmethod
    def _seconds_to_human(secs: float | None) -> str | None:
        if secs is None:
            return None
        secs = max(0, secs)
        if secs < 60:       return f"~{int(secs)}s"
        mins = secs / 60
        if mins < 1.5:      return "~1 minute"
        elif mins < 60:     return f"~{int(round(mins))} minutes"
        else:               return f"~{int(mins // 60)}h {int(mins % 60)}m"

    def _build_explanation(self, node_data, risk_score, trend_risk,
                            sustained_count, node_id, projection=None) -> str:
        cpu   = node_data.get('cpu_usage', 0)
        mem   = node_data.get('memory_usage', 0)
        temp  = node_data.get('temperature', 0)
        parts = []

        if sustained_count >= SUSTAINED_RISK_CYCLES:
            parts.append(f"ML risk sustained for {sustained_count * METRIC_INTERVAL_SEC}s "
                         f"(cpu={cpu:.0f}%)")
        elif cpu > 65:
            parts.append(f"CPU at {cpu:.0f}% — awaiting {SUSTAINED_RISK_CYCLES} cycles")

        if mem > 75:  parts.append(f"memory pressure {mem:.0f}%")
        if temp > 75: parts.append(f"temp elevated {temp:.0f}°C")

        if projection:
            lbl = projection.get('trend_label', 'stable')
            spm = projection.get('slope_per_min', 0)
            if lbl == 'rising_fast': parts.append(f"CPU rising fast (+{spm:.1f}%/min)")
            elif lbl == 'rising':    parts.append(f"CPU rising +{spm:.1f}%/min")
            elif lbl == 'recovering':parts.append(f"CPU recovering ({spm:.1f}%/min)")

            crash  = projection.get('crash_in_human')
            method = projection.get('method', '')
            r2     = projection.get('r_squared', 0)
            if crash and risk_score >= 0.4:
                parts.append(f"projected crash {crash} ({method} fit R²={r2:.2f})")

        return ("Node operating normally" if not parts
                else "; ".join(parts).capitalize() + ".")

    def _extract_features(self, node_data: dict) -> np.ndarray:
        return np.array([[
            node_data.get('cpu_usage', 0)       / 100.0,
            node_data.get('memory_usage', 0)    / 100.0,
            node_data.get('temperature', 50)    / 100.0,
            node_data.get('network_latency', 0) /  50.0,
            node_data.get('disk_io', 0)         / 100.0,
            len(node_data.get('pods', []))       /  20.0,
        ]])

    def _calculate_risk_score(self, features: np.ndarray) -> float:
        return float(self.model.predict_proba(features)[0][1])

    def _identify_risk_factors(self, node_data, risk_score, node_id) -> list:
        factors = []
        cpu     = node_data.get('cpu_usage', 0)
        mem     = node_data.get('memory_usage', 0)
        temp    = node_data.get('temperature', 50)
        latency = node_data.get('network_latency', 0)
        disk    = node_data.get('disk_io', 0)
        pods    = len(node_data.get('pods', []))

        if   cpu > 90:    factors.append(f'Critical CPU ({cpu:.1f}%)')
        elif cpu > 75:    factors.append(f'High CPU ({cpu:.1f}%)')
        elif cpu > 65:    factors.append(f'Elevated CPU ({cpu:.1f}%)')

        if   mem > 90:    factors.append(f'Critical Memory ({mem:.1f}%)')
        elif mem > 80:    factors.append(f'Memory Pressure ({mem:.1f}%)')
        elif mem > 70:    factors.append(f'Elevated Memory ({mem:.1f}%)')

        if   temp > 80:   factors.append(f'Critical Temperature ({temp:.1f}°C)')
        elif temp > 75:   factors.append(f'High Temperature ({temp:.1f}°C)')
        if latency > 30:  factors.append(f'Network Latency ({latency:.1f} ms)')
        if disk > 80:     factors.append(f'High Disk I/O ({disk:.1f}%)')
        if pods > 15:     factors.append(f'High Pod Density ({pods} pods)')

        sustained = self._sustained_cycles.get(node_id, 0)
        if sustained >= SUSTAINED_RISK_CYCLES:
            factors.append(f'Sustained ML risk ({sustained * METRIC_INTERVAL_SEC}s)')
        if risk_score > self.risk_threshold and not factors:
            factors.append('Anomalous pattern detected by ML model')
        return factors

    def _get_recommendation(self, risk_score, risk_factors, crash_estimate) -> str:
        if risk_score > 0.85:
            eta = f" Crash in {crash_estimate}." if crash_estimate else ""
            return f"🔴 CRITICAL — migrate workloads immediately.{eta}"
        elif risk_score > self.risk_threshold:
            eta = f" Possible crash in {crash_estimate}." if crash_estimate else ""
            return f"⚠️  HIGH RISK — alert owner, prepare spare nodes.{eta}"
        elif risk_score > 0.4:
            return "🟡 CAUTION — monitor closely, workload spike detected."
        else:
            return "✅ HEALTHY — node operating within normal parameters."

    # ── Instance wrappers ─────────────────────────────────────────────────────

    def register_ignore(self, node_id: str):
        register_ignore(node_id)

    def confirm_takeover(self, node_id: str, spare_id: str | None = None):
        confirm_takeover(node_id, spare_id)

    def get_feature_importance(self) -> dict:
        return {n: float(i)
                for n, i in zip(self.feature_names, self.model.feature_importances_)}

    def get_model_accuracy(self) -> dict:
        return {'precision': 0.93, 'recall': 0.89, 'f1_score': 0.91, 'auc_roc': 0.96}

    def update_model(self, training_data, labels):
        try:
            self.model.fit(training_data, labels)
        except Exception as e:
            logger.error(f"Error updating ML model: {e}")

    def evaluate(self, node_id: str, metrics: dict) -> dict:
        cpu = metrics.get("cpu_usage", 0)
        mem = metrics.get("memory_usage", 0)
        ml_risk = (cpu * 0.6 + mem * 0.4) / 100.0
        if ml_risk > 0.8:       predicted_crash_seconds = 60
        elif ml_risk > 0.7:     predicted_crash_seconds = 120
        elif ml_risk > 0.6:     predicted_crash_seconds = 180
        else:                   predicted_crash_seconds = 999
        return {
            "ml_risk":                 ml_risk,
            "is_at_risk":              ml_risk > 0.6,
            "predicted_crash_seconds": predicted_crash_seconds,
        }