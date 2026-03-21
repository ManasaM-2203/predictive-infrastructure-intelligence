"""
Event Management System
Tracks all system events with escalation timeline and audit trail support.
"""

import uuid
import json
import csv
from datetime import datetime, timedelta
from collections import deque
from io import StringIO
import logging

logger = logging.getLogger(__name__)


class EventManager:
    """
    Manages system events with history, filtering, escalation timeline,
    and per-node audit trail.
    """

    def __init__(self, max_events: int = 500):
        self.events     = deque(maxlen=max_events)
        self.max_events = max_events

        # escalation timeline: node_id → ordered list of milestone events
        self.escalation_timelines: dict[str, list] = {}

        self.event_stats = {
            'total': 0,
            'by_type': {
                'risk':         0,
                'action':       0,
                'info':         0,
                'escalation':   0,
                'admin_action': 0,
                'recovery':     0,
            }
        }

    # ── add event ─────────────────────────────────────────────────────────────

    def add_event(self, event_data: dict) -> dict | None:
        """
        Add a structured event.

        Required keys: type, title, description
        Optional keys: nodeId, details, timeline_milestone
        """
        try:
            event = {
                'id':          str(uuid.uuid4()),
                'type':        event_data.get('type', 'info'),
                'title':       event_data.get('title', 'Unknown Event'),
                'description': event_data.get('description', ''),
                'nodeId':      event_data.get('nodeId'),
                'details':     event_data.get('details', {}),
                'timestamp':   datetime.now().isoformat(),
                'timeString':  datetime.now().strftime('%H:%M:%S'),
                # Human-readable explanation from ML engine (if provided)
                'explanation': event_data.get('explanation', ''),
                # Crash time estimate
                'crash_estimate': event_data.get('crash_estimate'),
            }

            self.events.appendleft(event)

            # Stats
            self.event_stats['total'] += 1
            etype = event['type']
            if etype in self.event_stats['by_type']:
                self.event_stats['by_type'][etype] += 1

            # Escalation timeline tracking
            if event_data.get('timeline_milestone') and event.get('nodeId'):
                self._record_timeline(event)

            logger.info(f"📝 [{event['type'].upper()}] {event['title']}")
            return event

        except Exception as e:
            logger.error(f"Error adding event: {e}")
            return None

    # ── escalation timeline ───────────────────────────────────────────────────

    def _record_timeline(self, event: dict):
        """Track key milestones in the escalation journey per node."""
        nid = event['nodeId']
        if nid not in self.escalation_timelines:
            self.escalation_timelines[nid] = []

        self.escalation_timelines[nid].append({
            'timestamp':   event['timestamp'],
            'timeString':  event['timeString'],
            'milestone':   event['title'],
            'description': event['description'],
            'type':        event['type'],
        })

    def get_escalation_timeline(self, node_id: str) -> list:
        """Return ordered escalation milestones for a node."""
        return self.escalation_timelines.get(node_id, [])

    def clear_escalation_timeline(self, node_id: str):
        """Reset timeline after admin takeover / recovery."""
        self.escalation_timelines.pop(node_id, None)

    # ── querying ──────────────────────────────────────────────────────────────

    def get_events(self, event_type: str = None, limit: int = None) -> list:
        result = list(self.events)
        if event_type:
            result = [e for e in result if e['type'] == event_type]
        if limit:
            result = result[:limit]
        return result

    def get_events_by_node(self, node_id: str) -> list:
        return [e for e in self.events if e.get('nodeId') == node_id]

    def get_recent_events(self, minutes: int = 60) -> list:
        cutoff = datetime.now() - timedelta(minutes=minutes)
        return [
            e for e in self.events
            if datetime.fromisoformat(e['timestamp']) > cutoff
        ]

    def get_stats(self) -> dict:
        return self.event_stats.copy()

    def get_event_by_id(self, event_id: str) -> dict | None:
        return next((e for e in self.events if e['id'] == event_id), None)

    def clear_events(self):
        self.events.clear()
        self.escalation_timelines.clear()
        logger.info("Event log cleared")

    # ── export ────────────────────────────────────────────────────────────────

    def export_events(self, fmt: str = 'json') -> str:
        if fmt == 'json':
            return json.dumps(list(self.events), indent=2, default=str)

        if fmt == 'csv':
            output = StringIO()
            writer = csv.DictWriter(
                output,
                fieldnames=['id', 'type', 'title', 'description', 'timestamp']
            )
            writer.writeheader()
            for e in self.events:
                writer.writerow({k: e.get(k, '') for k in writer.fieldnames})
            return output.getvalue()

        raise ValueError(f"Unknown export format: {fmt}")

    # ── helpers ───────────────────────────────────────────────────────────────

    def _format_time(self, dt: datetime) -> str:
        return dt.strftime('%H:%M:%S')