"""
WorkerAgent - Represents the single employee monitoring all 5 nodes.

Responsibility:
  - Receives alerts from the ML engine per node
  - Tracks how many times an alert has been ignored
  - Triggers escalation to admin after ESCALATION_THRESHOLD ignores
  - Handles workload split decisions between spare nodes
  - Handles "set intensity" command to reduce load

FIX: plan_workload_split now sorts spare nodes by cpu_usage (least CPU first)
     so the least-loaded spare by actual compute pressure receives pods first,
     not just the one with fewest pods (which could already be at high CPU).

CHANGE (v2):
  - handle_command() now supports STOP_WORKLOAD and START_WORKLOAD via subprocess.
"""

import logging
import subprocess
from datetime import datetime

logger = logging.getLogger(__name__)

ESCALATION_THRESHOLD = 3   # ignored alerts before admin is called
MAX_ALERT_COUNT       = 10  # cap so count never grows unbounded


class WorkerAgent:
    """
    Single employee responsible for monitoring all nodes.
    Per-node state is tracked via node_states dict.
    """

    def __init__(self, node_id: str, owner: str = "admin"):
        self.node_id     = node_id
        self.owner       = owner
        self.alert_count = 0
        self.status      = "healthy"

        self.first_alert_time  = None
        self.last_alert_time   = None
        self.last_risk_score   = 0.0
        self.sustained_seconds = 0
        self.ignored_count     = 0

    # ── alert handling ────────────────────────────────────────────────────────

    def receive_alert(self, risk_score: float) -> dict:
        """
        Called every monitoring cycle when this node is at risk.
        Returns action dict describing what happened.
        NOTE: In the new flow, _handle_risk in app.py no longer calls this
        to avoid auto-incrementing alert_count. It is kept for compatibility.
        """
        now = datetime.now()

        if self.first_alert_time is None:
            self.first_alert_time = now

        self.last_alert_time  = now
        self.last_risk_score  = risk_score

        if self.alert_count < MAX_ALERT_COUNT:
            self.alert_count += 1

        self.ignored_count     += 1
        self.sustained_seconds  = self.alert_count * 3

        if risk_score > 0.8:
            self.status = "critical"
        elif risk_score > 0.65:
            self.status = "at_risk"
        else:
            self.status = "warning"

        action = {
            'alert_count':        self.alert_count,
            'ignored_count':      self.ignored_count,
            'status':             self.status,
            'sustained_seconds':  self.sustained_seconds,
            'escalate':           self.alert_count >= ESCALATION_THRESHOLD,
            'risk_score':         risk_score,
        }

        if self.alert_count >= ESCALATION_THRESHOLD:
            logger.warning(
                f"[WorkerAgent] Node {self.node_id} — "
                f"alert #{self.alert_count} ignored by owner '{self.owner}'. "
                f"Escalation required."
            )

        return action

    # ── command handling ──────────────────────────────────────────────────────

    def handle_command(self, command: str):
        """
        Dispatch incoming commands from the admin/system.
        Supported commands:
          - "STOP_WORKLOAD"  → launch stop_workload.py subprocess
          - "START_WORKLOAD" → launch workload.py subprocess
          - "set intensity"  → reduce load intensity on this node
        """
        if command == "STOP_WORKLOAD":
            logger.info(f"[{self.node_id}] STOP_WORKLOAD received → launching stop_workload.py")
            try:
                subprocess.Popen(["python", "stop_workload.py"])
            except Exception as e:
                logger.error(f"[{self.node_id}] Failed to launch stop_workload.py: {e}")
            return

        if command == "START_WORKLOAD":
            logger.info(f"[{self.node_id}] START_WORKLOAD received → launching workload.py")
            try:
                subprocess.Popen(["python", "workload.py"])
            except Exception as e:
                logger.error(f"[{self.node_id}] Failed to launch workload.py: {e}")
            return

        if command == "set intensity":
            logger.info(f"[{self.node_id}] Rectify received → reducing load intensity")
            self._reduce_intensity()
            return

        logger.warning(f"[{self.node_id}] Unknown command received: '{command}'")

    def _reduce_intensity(self):
        """
        Reduce workload intensity on this node to a safe level.
        SAFE placeholder — wire in your actual stress/load control logic here.
        """
        logger.info(f"[{self.node_id}] Intensity set to safe level")
        self.status = "recovering"

    # ── workload split decision ───────────────────────────────────────────────

    def plan_workload_split(self, pods: list, spare_nodes: list) -> dict:
        """
        Decide how to split pods across available spare nodes.
        Returns a migration plan dict.

        spare_nodes: list of dicts with keys:
            node_id, node_name, current_pods, cpu_usage (optional)

        Sorted by cpu_usage (least CPU first) so the split goes to the
        genuinely least-loaded spare node.
        """
        if not pods or not spare_nodes:
            return {'splits': [], 'total_pods': 0}

        sorted_spares = sorted(
            spare_nodes,
            key=lambda n: n.get('cpu_usage', n.get('current_pods', 0) * 10),
        )

        splits     = []
        pod_list   = list(pods)
        n_spares   = len(sorted_spares)
        chunk_size = max(1, len(pod_list) // n_spares)

        for i, spare in enumerate(sorted_spares):
            if i == n_spares - 1:
                assigned = pod_list[i * chunk_size:]
            else:
                assigned = pod_list[i * chunk_size: (i + 1) * chunk_size]

            if assigned:
                splits.append({
                    'target_node_id':   spare['node_id'],
                    'target_node_name': spare['node_name'],
                    'pods':             assigned,
                    'pod_count':        len(assigned),
                })

        logger.info(
            f"[WorkerAgent] Workload split plan for {self.node_id}: "
            f"{len(pod_list)} pods → {len(splits)} spare node(s) "
            f"(sorted by cpu_usage)"
        )
        return {
            'splits':     splits,
            'total_pods': len(pod_list),
        }

    # ── reset ─────────────────────────────────────────────────────────────────

    def reset(self):
        """Called after admin takeover or node recovery."""
        self.alert_count       = 0
        self.ignored_count     = 0
        self.status            = "healthy"
        self.first_alert_time  = None
        self.last_alert_time   = None
        self.last_risk_score   = 0.0
        self.sustained_seconds = 0
        logger.info(f"[WorkerAgent] Node {self.node_id} reset to healthy state.")

    # ── info ──────────────────────────────────────────────────────────────────

    def get_state(self) -> dict:
        return {
            'node_id':             self.node_id,
            'owner':               self.owner,
            'alert_count':         self.alert_count,
            'ignored_count':       self.ignored_count,
            'status':              self.status,
            'sustained_seconds':   self.sustained_seconds,
            'last_risk_score':     self.last_risk_score,
            'escalation_required': self.alert_count >= ESCALATION_THRESHOLD,
        }