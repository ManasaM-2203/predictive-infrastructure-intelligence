// ============================================================
// Prediction Graph Panel
// ============================================================

const GRAPH_COLORS = {
    observed:       '#60a5fa',
    proj_safe:      '#34d399',
    proj_warn:      '#fbbf24',
    proj_crit:      '#f87171',
    band_safe:      'rgba(52,211,153,0.12)',
    band_warn:      'rgba(251,191,36,0.12)',
    band_crit:      'rgba(248,113,113,0.12)',
    crash_line:     '#ef4444',
    grid:           '#1e293b',
    axis:           '#475569',
    text:           '#94a3b8',
    text_bright:    '#e2e8f0',
    dot_fill:       '#1e293b',
    bg:             '#0f172a',
    panel_bg:       '#111827',
};

let _graphPanel   = null;
let _graphCanvas  = null;
let _graphCtx     = null;
let _animFrame    = null;
let _pollInterval = null;
let _currentNodeId = null;

function openPredictionPanel(nodeId, nodeName) {
    closePredictionPanel();
    _currentNodeId = nodeId;

    const panel = document.createElement('div');
    panel.id        = 'prediction-panel';
    panel.className = 'pred-panel';
    panel.innerHTML = `
        <div class="pred-panel-header">
            <div class="pred-title-block">
                <span class="pred-icon">📈</span>
                <div>
                    <div class="pred-title">CPU Trend Prediction</div>
                    <div class="pred-subtitle" id="pred-node-name">${nodeName}</div>
                </div>
            </div>
            <div class="pred-header-meta">
                <span class="pred-method-badge" id="pred-method-badge">—</span>
                <span class="pred-r2" id="pred-r2"></span>
                <button class="pred-close-btn" onclick="closePredictionPanel()">✕</button>
            </div>
        </div>
        <div class="pred-metrics-row">
            <div class="pred-metric-card">
                <div class="pred-metric-label">Current CPU</div>
                <div class="pred-metric-value" id="pred-cpu">—</div>
            </div>
            <div class="pred-metric-card">
                <div class="pred-metric-label">Trend</div>
                <div class="pred-metric-value" id="pred-slope">—</div>
            </div>
            <div class="pred-metric-card pred-crash-card" id="pred-crash-card">
                <div class="pred-metric-label">Projected Crash</div>
                <div class="pred-metric-value pred-crash-val" id="pred-crash">—</div>
            </div>
            <div class="pred-metric-card">
                <div class="pred-metric-label">Risk Score</div>
                <div class="pred-metric-value" id="pred-risk">—</div>
            </div>
        </div>
        <div class="pred-canvas-wrap">
            <canvas id="pred-canvas"></canvas>
            <div class="pred-loading" id="pred-loading">
                <div class="pred-spinner"></div>
                <span>Collecting data…</span>
            </div>
        </div>
        <div class="pred-legend">
            <span class="pred-legend-item">
                <span class="pred-legend-dot" style="background:#60a5fa"></span>
                Observed
            </span>
            <span class="pred-legend-item">
                <span class="pred-legend-dash" id="pred-legend-proj"></span>
                Projection
            </span>
            <span class="pred-legend-item">
                <span class="pred-legend-band"></span>
                90% confidence
            </span>
            <span class="pred-legend-item">
                <span class="pred-legend-dash" style="background:#ef4444"></span>
                Crash threshold (95%)
            </span>
        </div>
    `;

    document.body.appendChild(panel);
    _graphPanel  = panel;
    _graphCanvas = document.getElementById('pred-canvas');
    _graphCtx    = _graphCanvas.getContext('2d');

    requestAnimationFrame(() => panel.classList.add('pred-panel-visible'));

    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            _resizeCanvas();
            _hideLoading();
            _fetchAndDraw(nodeId);
            _pollInterval = setInterval(() => _fetchAndDraw(nodeId), 3000);
        });
    });

    window.addEventListener('resize', _resizeCanvas);
}

function closePredictionPanel() {
    if (_pollInterval) { clearInterval(_pollInterval); _pollInterval = null; }
    if (_animFrame)    { cancelAnimationFrame(_animFrame); _animFrame = null; }
    window.removeEventListener('resize', _resizeCanvas);
    if (_graphPanel) {
        _graphPanel.classList.remove('pred-panel-visible');
        setTimeout(() => { if (_graphPanel) { _graphPanel.remove(); _graphPanel = null; } }, 350);
    }
    _currentNodeId = null;
}

async function _fetchAndDraw(nodeId) {
    try {
        const res  = await fetch(`/api/nodes/${nodeId}/trend`);
        if (!res.ok) return;
        const data = await res.json();
        _hideLoading();
        _updateMetaRow(data);
        _drawGraph(data);
    } catch (e) {
        _hideLoading();
    }
}

function _hideLoading() {
    const el = document.getElementById('pred-loading');
    if (el) el.style.display = 'none';
}

function _updateMetaRow(data) {
    const method = data.method || '—';
    const r2     = data.r_squared ?? 0;
    const cpu    = data.current_cpu ?? 0;
    const slope  = data.slope_per_min ?? 0;
    const crash  = data.crash_in_human;
    const risk   = data.risk_score ?? 0;
    const trend  = data.trend_label || 'stable';

    const badge = document.getElementById('pred-method-badge');
    if (badge) {
        badge.textContent = method === 'exponential' ? 'EXP FIT' : method === 'linear' ? 'LINEAR FIT' : 'LIVE';
        badge.className   = `pred-method-badge ${method === 'exponential' ? 'exp' : 'lin'}`;
    }
    const r2El = document.getElementById('pred-r2');
    if (r2El) r2El.textContent = method !== 'insufficient_data' ? `R²=${r2.toFixed(2)}` : '';

    const cpuEl = document.getElementById('pred-cpu');
    if (cpuEl) {
        cpuEl.textContent = `${cpu.toFixed(1)}%`;
        cpuEl.style.color = cpu > 90 ? '#f87171' : cpu > 75 ? '#fbbf24' : '#34d399';
    }

    const slopeEl = document.getElementById('pred-slope');
    if (slopeEl) {
        const sign = slope > 0 ? '+' : '';
        slopeEl.textContent = `${sign}${slope.toFixed(1)}%/min`;
        slopeEl.style.color = trend === 'rising_fast' ? '#f87171' : trend === 'rising' ? '#fbbf24' : trend === 'recovering' ? '#34d399' : '#94a3b8';
    }

    const crashEl   = document.getElementById('pred-crash');
    const crashCard = document.getElementById('pred-crash-card');
    if (crashEl) {
        if (crash) {
            crashEl.textContent = crash;
            crashEl.style.color = '#f87171';
            if (crashCard) crashCard.classList.add('pred-crash-active');
        } else {
            crashEl.textContent = 'No crash predicted';
            crashEl.style.color = '#34d399';
            if (crashCard) crashCard.classList.remove('pred-crash-active');
        }
    }

    const riskEl = document.getElementById('pred-risk');
    if (riskEl) {
        riskEl.textContent = `${(risk * 100).toFixed(0)}%`;
        riskEl.style.color = risk > 0.85 ? '#f87171' : risk > 0.65 ? '#fbbf24' : '#34d399';
    }

    const projLeg = document.getElementById('pred-legend-proj');
    if (projLeg) projLeg.style.background = _projColor(trend);
}

function _projColor(trend) {
    if (trend === 'rising_fast') return GRAPH_COLORS.proj_crit;
    if (trend === 'rising')      return GRAPH_COLORS.proj_warn;
    return GRAPH_COLORS.proj_safe;
}
function _bandColor(trend) {
    if (trend === 'rising_fast') return GRAPH_COLORS.band_crit;
    if (trend === 'rising')      return GRAPH_COLORS.band_warn;
    return GRAPH_COLORS.band_safe;
}

function _resizeCanvas() {
    if (!_graphCanvas) return;
    const wrap = _graphCanvas.parentElement;
    if (!wrap) return;
    const dpr = window.devicePixelRatio || 1;
    const w   = wrap.offsetWidth  || 600;
    const h   = wrap.offsetHeight || 280;
    if (w < 10 || h < 10) return;
    _graphCanvas.width  = w * dpr;
    _graphCanvas.height = h * dpr;
    _graphCanvas.style.width  = `${w}px`;
    _graphCanvas.style.height = `${h}px`;
    _graphCtx.setTransform(1, 0, 0, 1, 0, 0);
    _graphCtx.scale(dpr, dpr);
}

function _drawGraph(data) {
    const canvas = _graphCanvas;
    const ctx    = _graphCtx;
    if (!canvas || !ctx) return;
    _resizeCanvas();
    const dpr = window.devicePixelRatio || 1;
    const W   = canvas.width  / dpr;
    const H   = canvas.height / dpr;
    if (W < 10 || H < 10) return;

    const PAD = { top: 24, right: 28, bottom: 44, left: 52 };
    const gW  = W - PAD.left - PAD.right;
    const gH  = H - PAD.top  - PAD.bottom;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = GRAPH_COLORS.bg;
    ctx.fillRect(0, 0, W, H);

    const hist  = data.history_points   || [];
    const proj  = data.projected_points || [];
    const band  = data.confidence_band  || [];
    const trend = data.trend_label      || 'stable';

    if (!proj.length) { _drawInsufficientData(ctx, W, H); return; }

    const allX = [...hist.map(p => p.x_sec), ...proj.map(p => p.x_sec)];
    const allY = [...hist.map(p => p.cpu),   ...proj.map(p => p.cpu), ...band.map(p => p.hi), ...band.map(p => p.lo)];
    const xMin = allX.length ? Math.min(...allX) : 0;
    const xMax = allX.length ? Math.max(...allX) : 90;
    const yMin = 0;
    const yMax = 105;

    const toCanvasX = x => PAD.left + ((x - xMin) / Math.max(xMax - xMin, 1)) * gW;
    const toCanvasY = y => PAD.top  + (1 - (y - yMin) / (yMax - yMin)) * gH;

    ctx.strokeStyle = GRAPH_COLORS.grid;
    ctx.lineWidth   = 1;
    [0, 20, 40, 60, 80, 95, 100].forEach(pct => {
        const cy = toCanvasY(pct);
        ctx.beginPath();
        ctx.setLineDash(pct === 95 ? [] : [4, 4]);
        ctx.moveTo(PAD.left, cy);
        ctx.lineTo(PAD.left + gW, cy);
        ctx.stroke();
    });
    ctx.setLineDash([]);

    ctx.fillStyle  = GRAPH_COLORS.text;
    ctx.font       = '10px monospace';
    ctx.textAlign  = 'center';
    const tickCount = 6;
    for (let i = 0; i <= tickCount; i++) {
        const x  = xMin + (i / tickCount) * (xMax - xMin);
        const cx = toCanvasX(x);
        const lastHistX = hist.length ? hist[hist.length - 1].x_sec : 0;
        const relSec    = x - lastHistX;
        const label     = relSec <= 0 ? `${Math.round(x)}s` : `+${Math.round(relSec)}s`;
        ctx.fillText(label, cx, H - PAD.bottom + 16);
    }

    ctx.textAlign  = 'right';
    [0, 20, 40, 60, 80, 95, 100].forEach(pct => {
        const cy = toCanvasY(pct);
        ctx.fillStyle = pct === 95 ? '#f87171' : GRAPH_COLORS.text;
        ctx.fillText(`${pct}%`, PAD.left - 6, cy + 4);
    });

    if (hist.length && proj.length) {
        const nowX = hist[hist.length - 1].x_sec;
        const cx   = toCanvasX(nowX);
        ctx.strokeStyle = '#334155';
        ctx.lineWidth   = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(cx, PAD.top);
        ctx.lineTo(cx, PAD.top + gH);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle  = '#475569';
        ctx.textAlign  = 'center';
        ctx.font       = '9px monospace';
        ctx.fillText('NOW', cx, PAD.top - 6);
    }

    const crashY = toCanvasY(95);
    ctx.strokeStyle = GRAPH_COLORS.crash_line;
    ctx.lineWidth   = 1.5;
    ctx.setLineDash([6, 3]);
    ctx.beginPath();
    ctx.moveTo(PAD.left, crashY);
    ctx.lineTo(PAD.left + gW, crashY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = GRAPH_COLORS.crash_line;
    ctx.textAlign = 'left';
    ctx.font      = '10px monospace';
    ctx.fillText('CRASH', PAD.left + gW + 2, crashY + 4);

    if (band.length >= 2) {
        ctx.fillStyle = _bandColor(trend);
        ctx.beginPath();
        ctx.moveTo(toCanvasX(band[0].x_sec), toCanvasY(band[0].hi));
        band.forEach(p => ctx.lineTo(toCanvasX(p.x_sec), toCanvasY(p.hi)));
        [...band].reverse().forEach(p => ctx.lineTo(toCanvasX(p.x_sec), toCanvasY(p.lo)));
        ctx.closePath();
        ctx.fill();
    }

    if (proj.length >= 2) {
        ctx.strokeStyle = _projColor(trend);
        ctx.lineWidth   = 2;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        if (hist.length) { const lh = hist[hist.length - 1]; ctx.moveTo(toCanvasX(lh.x_sec), toCanvasY(lh.cpu)); }
        else { ctx.moveTo(toCanvasX(proj[0].x_sec), toCanvasY(proj[0].cpu)); }
        proj.forEach(p => ctx.lineTo(toCanvasX(p.x_sec), toCanvasY(p.cpu)));
        ctx.stroke();
        ctx.setLineDash([]);
        const last = proj[proj.length - 1];
        ctx.fillStyle = _projColor(trend);
        ctx.beginPath();
        ctx.arc(toCanvasX(last.x_sec), toCanvasY(last.cpu), 4, 0, Math.PI * 2);
        ctx.fill();
    }

    if (hist.length >= 2) {
        ctx.strokeStyle = GRAPH_COLORS.observed;
        ctx.lineWidth   = 2.5;
        ctx.lineJoin    = 'round';
        ctx.beginPath();
        ctx.moveTo(toCanvasX(hist[0].x_sec), toCanvasY(hist[0].cpu));
        hist.forEach(p => ctx.lineTo(toCanvasX(p.x_sec), toCanvasY(p.cpu)));
        ctx.stroke();
    }

    hist.forEach((p, i) => {
        const isLast = i === hist.length - 1;
        const cx = toCanvasX(p.x_sec);
        const cy = toCanvasY(p.cpu);
        ctx.fillStyle = GRAPH_COLORS.observed;
        ctx.beginPath();
        ctx.arc(cx, cy, isLast ? 5 : 3, 0, Math.PI * 2);
        ctx.fill();
        if (!isLast) {
            ctx.fillStyle = GRAPH_COLORS.bg;
            ctx.beginPath();
            ctx.arc(cx, cy, 1.5, 0, Math.PI * 2);
            ctx.fill();
        }
    });

    if (data.crash_in_seconds != null && data.crash_in_seconds > 0) {
        const lastHistX = hist.length ? hist[hist.length - 1].x_sec : 0;
        const crashX    = lastHistX + data.crash_in_seconds;
        if (crashX <= xMax) {
            const cx = toCanvasX(crashX);
            ctx.strokeStyle = 'rgba(248,113,113,0.5)';
            ctx.lineWidth   = 1;
            ctx.setLineDash([4, 2]);
            ctx.beginPath();
            ctx.moveTo(cx, PAD.top);
            ctx.lineTo(cx, toCanvasY(95));
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.fillStyle = '#f87171';
            ctx.textAlign = 'center';
            ctx.font      = 'bold 10px monospace';
            ctx.fillText(`⚡ ${data.crash_in_human}`, cx, PAD.top + 12);
        }
    }

    ctx.strokeStyle = GRAPH_COLORS.axis;
    ctx.lineWidth   = 1;
    ctx.beginPath();
    ctx.moveTo(PAD.left, PAD.top);
    ctx.lineTo(PAD.left, PAD.top + gH);
    ctx.lineTo(PAD.left + gW, PAD.top + gH);
    ctx.stroke();
}

function _drawInsufficientData(ctx, W, H) {
    ctx.fillStyle  = '#475569';
    ctx.font       = '13px monospace';
    ctx.textAlign  = 'center';
    ctx.fillText('Collecting data — graph will appear in ~12 seconds', W / 2, H / 2 - 10);
    ctx.font       = '11px monospace';
    ctx.fillStyle  = '#334155';
    ctx.fillText('Need at least 4 readings (one per 3s interval)', W / 2, H / 2 + 12);
}

(function _injectStyles() {
    if (document.getElementById('pred-panel-styles')) return;
    const s = document.createElement('style');
    s.id = 'pred-panel-styles';
    s.textContent = `
    .pred-panel {
        position: fixed; bottom: 0; right: 0;
        width: min(680px, 98vw); height: min(560px, 90vh);
        background: #0f172a; border: 1px solid #1e3a5f;
        border-bottom: none; border-right: none; border-radius: 12px 0 0 0;
        box-shadow: -4px -4px 40px rgba(0,0,0,0.7);
        display: flex; flex-direction: column; z-index: 5000;
        opacity: 0; transform: translateY(30px);
        transition: opacity 0.3s ease, transform 0.3s ease;
        font-family: 'JetBrains Mono', 'Fira Code', monospace; overflow: hidden;
    }
    .pred-panel-visible { opacity: 1; transform: translateY(0); }
    .pred-panel-header {
        display: flex; align-items: center; justify-content: space-between;
        padding: 14px 18px;
        background: linear-gradient(90deg, #0f1f3a 0%, #0f172a 100%);
        border-bottom: 1px solid #1e293b; flex-shrink: 0;
    }
    .pred-title-block { display: flex; align-items: center; gap: 12px; }
    .pred-icon   { font-size: 22px; }
    .pred-title  { font-size: 14px; font-weight: 700; color: #e2e8f0; letter-spacing: 0.05em; }
    .pred-subtitle { font-size: 11px; color: #64748b; margin-top: 2px; }
    .pred-header-meta { display: flex; align-items: center; gap: 10px; }
    .pred-method-badge { font-size: 10px; font-weight: 700; letter-spacing: 0.08em; padding: 3px 8px; border-radius: 4px; text-transform: uppercase; }
    .pred-method-badge.lin { background: #1e3a5f; color: #60a5fa; border: 1px solid #2563eb; }
    .pred-method-badge.exp { background: #2d1b4e; color: #c084fc; border: 1px solid #7c3aed; }
    .pred-r2 { font-size: 11px; color: #475569; }
    .pred-close-btn { background: none; border: none; color: #475569; cursor: pointer; font-size: 16px; padding: 4px 6px; border-radius: 4px; transition: background 0.15s; }
    .pred-close-btn:hover { background: #1e293b; color: #e2e8f0; }
    .pred-metrics-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 1px; background: #1e293b; border-bottom: 1px solid #1e293b; flex-shrink: 0; }
    .pred-metric-card { background: #111827; padding: 10px 14px; display: flex; flex-direction: column; gap: 3px; }
    .pred-metric-label { font-size: 9px; color: #475569; text-transform: uppercase; letter-spacing: 0.1em; }
    .pred-metric-value { font-size: 18px; font-weight: 700; color: #e2e8f0; font-variant-numeric: tabular-nums; }
    .pred-crash-card { position: relative; overflow: hidden; }
    .pred-crash-card::before { content: ''; position: absolute; inset: 0; background: transparent; transition: background 0.3s; }
    .pred-crash-card.pred-crash-active::before { background: rgba(248,113,113,0.06); animation: pred-pulse 2s ease-in-out infinite; }
    @keyframes pred-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.5; } }
    .pred-crash-val { position: relative; z-index: 1; }
    .pred-canvas-wrap { flex: 1; position: relative; min-height: 0; height: 280px; padding: 10px 12px 0; background: #0f172a; }
    #pred-canvas { display: block; width: 100%; }
    .pred-loading { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; color: #475569; font-size: 13px; background: #0f172a; }
    .pred-spinner { width: 28px; height: 28px; border: 3px solid #1e293b; border-top-color: #3b82f6; border-radius: 50%; animation: pred-spin 0.8s linear infinite; }
    @keyframes pred-spin { to { transform: rotate(360deg); } }
    .pred-legend { display: flex; align-items: center; gap: 16px; padding: 8px 16px; background: #0a0f1a; border-top: 1px solid #1e293b; flex-shrink: 0; flex-wrap: wrap; }
    .pred-legend-item { display: flex; align-items: center; gap: 6px; font-size: 10px; color: #64748b; letter-spacing: 0.04em; }
    .pred-legend-dot { width: 8px; height: 8px; border-radius: 50%; }
    .pred-legend-dash { width: 18px; height: 2px; background: #34d399; border-radius: 2px; }
    .pred-legend-band { width: 14px; height: 8px; background: rgba(52,211,153,0.25); border-radius: 2px; border: 1px solid rgba(52,211,153,0.4); }
    `;
    document.head.appendChild(s);
})();

// ============================================================
// Predictive Infrastructure Intelligence — Frontend
// ============================================================

const API_BASE = '/api';

const _activeToasts = {};
const _ignoredNodes = {};

let _otpModalState = {
    nodeId:          null,
    nodeName:        null,
    selectedTargets: new Set(),
    onSuccess:       null,
};

// ============================================================
// InfrastructureMonitor
// ============================================================
class InfrastructureMonitor {
    constructor() {
        this.eventFilter      = 'all';
        this.backendConnected = false;
        this._lastNodeStates  = {};
    }

    async initialize() {
        try {
            const h = await fetch(`${API_BASE}/health`);
            if (h.ok) { this.backendConnected = true; }
        } catch (_) {}
        this.startMonitoring();
    }

    async startMonitoring() {
        await Promise.all([this.fetchStats(), this.fetchNodes(), this.fetchEvents()]);
        setInterval(() => this.fetchStats(),           3000);
        setInterval(() => this.fetchNodes(),           2000);
        setInterval(() => this.fetchEvents(),          1500);
        setInterval(() => this.fetchRectifyRequests(), 5000);
        this._setupEventStream();
        if (this.backendConnected) {
            try { await fetch(`${API_BASE}/monitoring/start`, { method: 'POST' }); } catch (_) {}
        }
        this.fetchRectifyRequests();
    }

    async fetchStats() {
        try {
            const res  = await fetch(`${API_BASE}/stats`);
            if (!res.ok) return;
            const data = await res.json();
            this._setText('nodes-monitored', data.nodes_monitored ?? 0);
            this._setText('risks-detected',  data.risks_detected  ?? 0);
            this._setText('workloads-moved', data.workloads_moved ?? 0);
            if (data.spare_nodes !== undefined) this._setText('spare-nodes', data.spare_nodes);
            this.updateTimestamp();
        } catch (e) {}
    }

    async fetchNodes() {
        try {
            const res   = await fetch(`${API_BASE}/nodes`);
            if (!res.ok) return;
            const nodes = await res.json();
            this._checkForAlerts(nodes);
            this.renderAllNodes(nodes);
        } catch (e) {}
    }

    async fetchRectifyRequests() {
        try {
            const res  = await fetch(`${API_BASE}/rectify-requests`);
            if (!res.ok) return;
            const list = await res.json();
            this._renderRectifyBanners(list);
        } catch (e) {}
    }

    _renderRectifyBanners(requests) {
        let container = document.getElementById('rectify-banner-container');
        if (!container) {
            container = document.createElement('div');
            container.id = 'rectify-banner-container';
            const nodeSection = document.querySelector('.node-section') || document.querySelector('main') || document.body;
            nodeSection.insertBefore(container, nodeSection.firstChild);
        }
        container.innerHTML = '';
        const pending = requests.filter(r => r.status === 'pending');
        if (!pending.length) return;

        pending.forEach(req => {
            const banner = document.createElement('div');
            banner.className = 'rectify-request-banner';
            banner.dataset.requestId = req.id;
            const targets = req.target_node_names?.join(', ') || 'unknown';
            const timeAgo = this.formatTimeString(req.created_at);

            banner.innerHTML = `
                <div class="rectify-banner-icon">🔧</div>
                <div class="rectify-banner-body">
                    <div class="rectify-banner-title">Node owner requested migration</div>
                    <div class="rectify-banner-detail">
                        <strong>${req.source_node_name}</strong> wants to move load to
                        <strong>${targets}</strong>
                        <span class="rectify-banner-time">${timeAgo}</span>
                    </div>
                </div>
                <div class="rectify-banner-actions">
                    <button class="rectify-approve-btn"
                        data-source="${req.source_node_id}"
                        data-source-name="${req.source_node_name}"
                        data-targets='${JSON.stringify(req.target_node_ids)}'
                        data-target-names="${targets}"
                        data-req-id="${req.id}">
                        ✅ Approve
                    </button>
                    <button class="rectify-override-btn"
                        data-source="${req.source_node_id}"
                        data-source-name="${req.source_node_name}"
                        data-req-id="${req.id}">
                        ✏️ Override
                    </button>
                    <button class="rectify-dismiss-btn" data-req-id="${req.id}">✕</button>
                </div>
            `;

            banner.querySelector('.rectify-approve-btn').addEventListener('click', async (e) => {
                const btn        = e.currentTarget;
                const sourceId   = btn.dataset.source;
                const sourceName = btn.dataset.sourceName;
                const targetIds  = JSON.parse(btn.dataset.targets || '[]');
                const reqId      = btn.dataset.reqId;
                _otpModalState.preselectedTargets = new Set(targetIds);
                _otpModalState.reqId = reqId;
                requestOtpAndShowModal(sourceId, sourceName, () => {
                    this.fetchNodes(); this.fetchEvents(); this.fetchStats(); this.fetchRectifyRequests();
                });
            });

            banner.querySelector('.rectify-override-btn').addEventListener('click', (e) => {
                const btn        = e.currentTarget;
                const sourceId   = btn.dataset.source;
                const sourceName = btn.dataset.sourceName;
                const reqId      = btn.dataset.reqId;
                _otpModalState.preselectedTargets = new Set();
                _otpModalState.reqId = reqId;
                requestOtpAndShowModal(sourceId, sourceName, () => {
                    this.fetchNodes(); this.fetchEvents(); this.fetchStats(); this.fetchRectifyRequests();
                });
            });

            banner.querySelector('.rectify-dismiss-btn').addEventListener('click', async (e) => {
                const reqId = e.currentTarget.dataset.reqId;
                await fetch(`${API_BASE}/rectify-requests/${reqId}`, { method: 'DELETE' });
                banner.remove();
            });

            container.appendChild(banner);
        });
    }

    _checkForAlerts(nodes) {
        nodes.forEach(node => {
            const nid       = node.node_id;
            const alertCnt  = node.alert_count ?? 0;
            const escalated = node.escalation_required ?? false;
            const isSpare   = node.is_spare ?? false;
            const prevState = this._lastNodeStates[nid] || { alert_count: 0, escalation_required: false };

            if (isSpare) return;
            _ignoredNodes[nid] = alertCnt;

            if (alertCnt > prevState.alert_count && alertCnt > 0) {
                if (!_activeToasts[nid]) showAlertToast(node, this);
                else updateToastCounter(nid, alertCnt, escalated);
            }
            if (escalated && !prevState.escalation_required && _activeToasts[nid]) {
                updateToastToAdminMode(nid, node, this);
            }
            if (alertCnt === 0 && prevState.alert_count > 0) dismissToast(nid);

            this._lastNodeStates[nid] = { alert_count: alertCnt, escalation_required: escalated };
        });
    }

    renderAllNodes(nodes) {
        if (!nodes?.length) return;
        const activeNodes = nodes.filter(n => !n.is_spare);
        const spareNodes  = nodes.filter(n =>  n.is_spare);
        const grid = document.getElementById('node-grid');
        if (grid) this._reconcileGrid(grid, nodes);
        const nodeCards = document.getElementById('node-cards');
        if (nodeCards) { nodeCards.innerHTML = ''; activeNodes.forEach(n => nodeCards.appendChild(this._buildDetailCard(n))); }
        const spareCards = document.getElementById('spare-node-cards');
        if (spareCards) { spareCards.innerHTML = ''; spareNodes.forEach(n => spareCards.appendChild(this._buildDetailCard(n, true))); }
        this._attachAdminListeners();
    }

    _reconcileGrid(grid, nodes) {
        const cards = grid.querySelectorAll('.node-card, .spare-node-card');
        if (cards.length !== nodes.length) {
            grid.innerHTML = '';
            nodes.forEach(n => {
                const c = document.createElement('div');
                c.className = n.is_spare ? 'node-card spare-node' : 'node-card';
                this._updateGridCard(c, n);
                grid.appendChild(c);
            });
        } else {
            cards.forEach((c, i) => this._updateGridCard(c, nodes[i]));
        }
    }

    _updateGridCard(card, node) {
        const cpu       = node.cpu_usage        ?? 0;
        const mem       = node.memory_usage     ?? 0;
        const temp      = node.temperature      ?? 0;
        const lat       = node.network_latency  ?? 0;
        const disk      = node.disk_io          ?? 0;
        const pods      = node.pods?.length     ?? 0;
        const risk      = node.risk_score       ?? 0;
        const trend     = node.trend_risk       ?? 0;
        const conf      = node.confidence       ?? 0;
        const alerts    = node.alert_count      ?? 0;
        const escalated = node.escalation_required ?? false;
        const ownerSt   = node.owner_status     ?? 'healthy';
        const isSpare   = node.is_spare         ?? false;
        const sustained = node.sustained_cycles ?? 0;
        const crashEst  = node.crash_estimate;
        const expl      = node.explanation      ?? '';
        const rec       = node.recommendation   ?? '';

        const isRisk       = risk > 0.65;
        const isPredictive = trend > 0.2 && risk <= 0.65;
        card.classList.toggle('predictive', isPredictive && !isSpare);
        card.classList.toggle('at-risk',    isRisk && !isSpare);
        card.classList.toggle('escalation', escalated && !isSpare);
        card.classList.toggle('spare-node', isSpare);

        const cpuCls  = cpu  > 85 ? 'critical' : cpu  > 70 ? 'warning' : '';
        const memCls  = mem  > 85 ? 'critical' : mem  > 75 ? 'warning' : '';
        const tempCls = temp > 75 ? 'critical' : '';

        card.innerHTML = `
            <div class="node-name">
                <span class="node-status-indicator"></span>
                ${node.node_name}
                ${isSpare ? '<span class="spare-badge">SPARE</span>' : ''}
                <div class="taint-badges"></div>
            </div>
            <div class="ai-risk">
                <div class="metric-row"><span>Risk</span><span>${(risk*100).toFixed(0)}%</span></div>
                <div class="metric-row"><span>Trend</span><span>${(trend*100).toFixed(0)}%</span></div>
                <div class="metric-row"><span>Confidence</span><span>${conf.toFixed(0)}%</span></div>
                ${sustained > 0 ? `<div class="metric-row"><span>Sustained</span><span>${sustained*3}s</span></div>` : ''}
            </div>
            ${expl     ? `<div class="explanation-box">🔍 ${expl}</div>` : ''}
            ${crashEst ? `<div class="crash-estimate">⏱ Crash estimate: <strong>${crashEst}</strong></div>` : ''}
            <div class="metric-row"><span>CPU</span><span>${cpu.toFixed(1)}%</span></div>
            <div class="metric-bar"><div class="metric-fill ${cpuCls}" style="width:${Math.min(cpu,100)}%"></div></div>
            <div class="metric-row"><span>Memory</span><span>${mem.toFixed(1)}%</span></div>
            <div class="metric-bar"><div class="metric-fill ${memCls}" style="width:${Math.min(mem,100)}%"></div></div>
            <div class="metric-row"><span>Temperature</span><span>${temp.toFixed(1)}°C</span></div>
            <div class="metric-bar"><div class="metric-fill ${tempCls}" style="width:${Math.min(temp,100)}%"></div></div>
            <div class="metric-row"><span>Latency</span><span>${lat.toFixed(1)}ms</span></div>
            <div class="metric-row"><span>Disk</span><span>${disk.toFixed(1)}%</span></div>
            <div class="metric-bar"><div class="metric-fill" style="width:${Math.min(disk,100)}%"></div></div>
            <div class="metric-row"><span>Pods</span><span>${pods}</span></div>
            <div class="metric-row">
                <span>Owner Status</span>
                <span class="owner-status owner-${ownerSt}">${ownerSt}</span>
            </div>
            ${alerts > 0 ? `<div class="metric-row"><span>Alerts Ignored</span><span class="alert-badge">${alerts}/3</span></div>` : ''}
            ${risk > 0.85 && !isSpare ? `<div class="risk-label critical">🔴 Critical — ${rec}</div>` :
              risk > 0.65 && !isSpare ? `<div class="risk-label warn">⚠ At Risk — ${rec}</div>` :
                                        `<div class="risk-label ok">✓ Healthy</div>`}
            ${escalated && !isSpare ? `<div class="escalation-banner">🚨 Admin Required — owner ignored ${alerts} alerts</div>` : ''}
            <div class="node-actions">
                ${!isSpare ? `<button class="action-btn predict-btn" data-id="${node.node_id}" data-name="${node.node_name}">📈 Predict</button>` : ''}
                ${escalated && !isSpare ? `
                    <button class="action-btn admin-takeover-btn escalate-btn"
                        data-node-id="${node.node_id}"
                        data-node-name="${node.node_name}">
                        🔐 Admin Takeover
                    </button>` : ''}
            </div>
        `;

        const bb = card.querySelector('.taint-badges');
        (node.taints ?? []).forEach(t => {
            const b = document.createElement('span');
            b.className   = 'taint-badge';
            b.textContent = `${t.key}:${t.effect}`;
            bb.appendChild(b);
        });

        const dot = card.querySelector('.node-status-indicator');
        if (dot) {
            dot.style.background = escalated ? '#ff4444' : isRisk ? '#ff8800' : isSpare ? '#4488ff' : node.taints?.length ? 'orange' : '#44cc44';
        }

        card.querySelector('.predict-btn') ?.addEventListener('click', () => openPredictionPanel(node.node_id, node.node_name));
    }

    _buildDetailCard(node, forceSpare = false) {
        const isSpare   = forceSpare || (node.is_spare ?? false);
        const escalated = node.escalation_required ?? false;
        const ownerSt   = node.owner_status ?? 'healthy';
        const alerts    = node.alert_count  ?? 0;
        const risk      = node.risk_score   ?? 0;
        const expl      = node.explanation  ?? '';
        const crashEst  = node.crash_estimate;
        const card      = document.createElement('div');
        card.className  = isSpare ? 'spare-node-card' : 'node-card';
        if (escalated && !isSpare) card.classList.add('escalation');
        card.innerHTML = `
            <h3>
                ${node.node_name}
                ${alerts > 0 ? `<span class="alert-badge">${alerts}/3</span>` : ''}
                ${isSpare   ? `<span class="spare-badge">SPARE</span>` : ''}
            </h3>
            <p>CPU: ${(node.cpu_usage ?? 0).toFixed(1)}%</p>
            <p>Memory: ${(node.memory_usage ?? 0).toFixed(1)}%</p>
            <p>Temperature: ${(node.temperature ?? 0).toFixed(1)}°C</p>
            <p>Latency: ${(node.network_latency ?? 0).toFixed(1)}ms</p>
            <p>Disk: ${(node.disk_io ?? 0).toFixed(1)}%</p>
            <p>Pods: ${node.pods?.length ?? 0}</p>
            <p>Status: ${node.status ?? 'healthy'}</p>
            <p>Owner: <span class="owner-status owner-${ownerSt}">${ownerSt}</span></p>
            <p class="risk-score">Risk: ${(risk * 100).toFixed(1)}%</p>
            ${expl     ? `<p class="explanation-text">🔍 ${expl}</p>` : ''}
            ${crashEst ? `<p class="crash-estimate">⏱ Crash: ${crashEst}</p>` : ''}
            ${escalated && !isSpare ? `<p class="escalation-indicator">🚨 Admin Required</p>` : ''}
            ${escalated && !isSpare ? `
                <button class="action-btn admin-takeover-btn escalate-btn"
                    data-node-id="${node.node_id}"
                    data-node-name="${node.node_name}">
                    🔐 Admin Takeover
                </button>` : ''}
        `;
        return card;
    }

    _attachAdminListeners() {
        document.querySelectorAll('.admin-takeover-btn').forEach(btn => {
            if (btn.dataset.bound) return;
            btn.dataset.bound = 'true';
            btn.addEventListener('click', () => {
                const nodeId   = btn.getAttribute('data-node-id');
                const nodeName = btn.getAttribute('data-node-name');
                _otpModalState.preselectedTargets = new Set();
                _otpModalState.reqId = null;
                requestOtpAndShowModal(nodeId, nodeName, () => {
                    this.fetchNodes(); this.fetchEvents(); this.fetchStats(); this.fetchRectifyRequests();
                });
            });
        });
    }

    async showTimeline(nodeId, nodeName) {
        try {
            const res      = await fetch(`${API_BASE}/nodes/${nodeId}/timeline`);
            const timeline = await res.json();
            renderTimelinePanel(nodeId, nodeName, timeline);
        } catch (e) {}
    }

    async applyTaint(id) {
        try { await fetch(`${API_BASE}/nodes/${id}/taint`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ taint: 'degradation=true:NoSchedule' }) }); } catch (e) {}
        await this.fetchNodes(); await this.fetchEvents();
    }
    async removeTaint(id) {
        try { await fetch(`${API_BASE}/nodes/${id}/remove-taint`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'degradation' }) }); } catch (e) {}
        await this.fetchNodes(); await this.fetchEvents();
    }
    async drainNode(id) {
        try { await fetch(`${API_BASE}/nodes/${id}/drain`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ grace_period: 30 }) }); } catch (e) {}
        await this.fetchNodes(); await this.fetchEvents();
    }

    async fetchEvents() {
        try {
            const res    = await fetch(`${API_BASE}/events`);
            if (!res.ok) return;
            const events = await res.json();
            this.renderEvents(events);
        } catch (e) {}
    }

    renderEvents(events) {
        const list = document.getElementById('event-list');
        if (!list) return;
        let filtered = events;
        if (this.eventFilter !== 'all') filtered = events.filter(e => e.type === this.eventFilter);
        filtered = filtered.slice(0, 50);
        const icons = { risk:'⚠️', action:'✅', info:'ℹ️', escalation:'🚨', admin_action:'🔐', recovery:'💚' };
        filtered.forEach(event => {
            if (list.querySelector(`[data-event-id="${event.id}"]`)) return;
            const el = document.createElement('div');
            el.className       = `event-item ${event.type}`;
            el.dataset.eventId = event.id;
            el.innerHTML = `
                <div class="event-icon">${icons[event.type] ?? 'ℹ️'}</div>
                <div class="event-content">
                    <div class="event-title">${event.title}</div>
                    <div class="event-description">${event.description}</div>
                    ${event.explanation    ? `<div class="event-explanation">🔍 ${event.explanation}</div>` : ''}
                    ${event.crash_estimate ? `<div class="event-crash">⏱ ${event.crash_estimate}</div>` : ''}
                </div>
                <div class="event-time">${this.formatTimeString(event.timestamp)}</div>
            `;
            list.prepend(el);
        });
        const all = list.querySelectorAll('.event-item');
        if (all.length > 100) for (let i = 100; i < all.length; i++) all[i].remove();
    }

    _setupEventStream() {
        if (!window.EventSource) return;
        const es = new EventSource(`${API_BASE}/events/stream`);
        es.onmessage = () => { this.fetchNodes(); this.fetchEvents(); };
        es.onerror   = () => {};
    }

    formatTimeString(iso) {
        const d = new Date(iso);
        if (isNaN(d)) return '';
        const s = Math.floor((Date.now() - d) / 1000);
        if (s < 60)   return `${s}s ago`;
        if (s < 3600) return `${Math.floor(s / 60)}m ago`;
        return d.toLocaleTimeString();
    }
    updateTimestamp() { this._setText('last-update', 'Just now'); }
    _setText(id, v)   { const el = document.getElementById(id); if (el) el.textContent = v; }
}

// ============================================================
// ALERT TOAST
// ============================================================

function showAlertToast(node, monitor) {
    dismissToast(node.node_id);
    let tc = document.getElementById('toast-container');
    if (!tc) { tc = document.createElement('div'); tc.id = 'toast-container'; document.body.appendChild(tc); }
    const toast = document.createElement('div');
    toast.className      = 'alert-toast';
    toast.dataset.nodeId = node.node_id;
    _renderToastContent(toast, node, node.alert_count ?? 0, node.escalation_required ?? false, monitor);
    tc.appendChild(toast);
    _activeToasts[node.node_id] = toast;
    requestAnimationFrame(() => toast.classList.add('toast-visible'));
}

function _renderToastContent(toast, node, alertCnt, escalated, monitor) {
    const nid  = node.node_id;
    const MAX  = 3;
    const cpu  = node.cpu_usage ?? 0;
    const risk = node.risk_score ?? 0;
    const dots = Array.from({ length: MAX }, (_, i) =>
        `<span class="ignore-dot ${i < alertCnt ? 'filled' : ''}"></span>`
    ).join('');

    toast.innerHTML = `
        <div class="toast-header">
            <span class="toast-icon">⚠️</span>
            <span class="toast-node-name">${node.node_name}</span>
            <button class="toast-close">✕</button>
        </div>
        <div class="toast-body">
            <div class="toast-metric"><span>CPU</span><span class="toast-value critical">${cpu.toFixed(1)}%</span></div>
            <div class="toast-metric"><span>Risk</span><span class="toast-value">${(risk*100).toFixed(0)}%</span></div>
            ${node.crash_estimate ? `<div class="toast-crash">⏱ ${node.crash_estimate}</div>` : ''}
            <div class="toast-explanation">${node.explanation || 'Sustained high CPU detected'}</div>
        </div>
        ${escalated ? `
            <div class="toast-escalated">🚨 Owner ignored all ${MAX} alerts. Admin intervention required.</div>
            <div class="toast-actions">
                <button class="toast-btn admin-otp-btn" data-node-id="${nid}" data-node-name="${node.node_name}">
                    🔐 Admin Takeover
                </button>
            </div>
        ` : `
            <div class="toast-ignore-track">
                <span class="ignore-label">Ignored ${alertCnt}/${MAX}</span>
                <div class="ignore-dots">${dots}</div>
            </div>
            <div class="toast-actions">
                <button class="toast-btn ignore-btn">Ignore (${MAX - alertCnt} left)</button>
                <button class="toast-btn rectify-btn">✅ Rectify</button>
            </div>
        `}
    `;

    toast.querySelector('.toast-close')?.addEventListener('click', () => dismissToast(nid));
    toast.querySelector('.ignore-btn') ?.addEventListener('click', () => ignoreAlert(nid, monitor));
    toast.querySelector('.rectify-btn')?.addEventListener('click', () => showRectifyModal(node, monitor));
    toast.querySelector('.admin-otp-btn')?.addEventListener('click', () => {
        dismissToast(nid);
        _otpModalState.preselectedTargets = new Set();
        _otpModalState.reqId = null;
        requestOtpAndShowModal(nid, node.node_name, () => {
            monitor.fetchNodes(); monitor.fetchEvents(); monitor.fetchStats();
        });
    });
}

function updateToastCounter(nid, alertCnt, escalated) {
    const toast = _activeToasts[nid];
    if (!toast) return;
    toast.querySelectorAll('.ignore-dot').forEach((d, i) => d.classList.toggle('filled', i < alertCnt));
    const lbl = toast.querySelector('.ignore-label');
    if (lbl) lbl.textContent = `Ignored ${alertCnt}/3`;
    const btn = toast.querySelector('.ignore-btn');
    if (btn) btn.textContent = `Ignore (${3 - alertCnt} left)`;
}

function updateToastToAdminMode(nid, node, monitor) {
    const toast = _activeToasts[nid];
    if (!toast) return;
    const track   = toast.querySelector('.toast-ignore-track');
    const actions = toast.querySelector('.toast-actions');
    if (track) track.remove();
    if (actions) {
        actions.outerHTML = `
            <div class="toast-escalated">🚨 Owner ignored all 3 alerts. Admin intervention required.</div>
            <div class="toast-actions">
                <button class="toast-btn admin-otp-btn" data-node-id="${nid}">🔐 Admin Takeover</button>
            </div>`;
    }
    toast.querySelector('.admin-otp-btn')?.addEventListener('click', () => {
        dismissToast(nid);
        _otpModalState.preselectedTargets = new Set();
        _otpModalState.reqId = null;
        requestOtpAndShowModal(nid, node.node_name, () => {
            monitor.fetchNodes(); monitor.fetchEvents(); monitor.fetchStats();
        });
    });
}

function dismissToast(nid) {
    const t = _activeToasts[nid];
    if (!t) return;
    t.classList.remove('toast-visible');
    setTimeout(() => t.remove(), 300);
    delete _activeToasts[nid];
}

async function ignoreAlert(nodeId, monitor) {
    try {
        await fetch(`${API_BASE}/agent/action/${nodeId}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'ignore' }),
        });
        await monitor.fetchNodes();
    } catch (e) {}
}

// ============================================================
// RECTIFY MODAL
// ============================================================

function showRectifyModal(sourceNode, monitor) {
    const existing = document.getElementById('rectify-modal');
    if (existing) existing.remove();

    const modal = document.createElement('div');
    modal.id        = 'rectify-modal';
    modal.className = 'modal-overlay';
    modal.innerHTML = `
        <div class="modal-box rectify-box">
            <div class="modal-header">
                <h2>🔧 Rectify — Migrate Load</h2>
                <button class="modal-close-btn" id="rectify-close">✕</button>
            </div>
            <div class="modal-body">
                <p class="rectify-source">
                    Source: <strong>${sourceNode.node_name}</strong>
                    — CPU <strong>${(sourceNode.cpu_usage ?? 0).toFixed(1)}%</strong>
                    — ${sourceNode.pods?.length ?? 0} pods
                </p>
                <p class="rectify-hint">Select spare node(s) to receive the workload:</p>
                <div id="spare-node-list" class="spare-node-list">
                    <div class="loading-spares">Loading spare nodes…</div>
                </div>
                <div class="rectify-actions">
                    <button id="rectify-cancel-btn" class="modal-btn cancel">Cancel</button>
                    <button id="rectify-confirm-btn" class="modal-btn confirm" disabled>Send Request to Admin</button>
                </div>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
    document.getElementById('rectify-close').addEventListener('click',      () => modal.remove());
    document.getElementById('rectify-cancel-btn').addEventListener('click', () => modal.remove());
    loadSpareNodesForRectify(sourceNode, modal, monitor);
}

async function loadSpareNodesForRectify(sourceNode, modal, monitor) {
    const listEl     = document.getElementById('spare-node-list');
    const confirmBtn = document.getElementById('rectify-confirm-btn');
    try {
        const res    = await fetch(`${API_BASE}/nodes`);
        const nodes  = await res.json();
        const spares = nodes.filter(n => n.is_spare);
        if (!spares.length) { listEl.innerHTML = '<p class="no-spares">No spare nodes available.</p>'; return; }

        listEl.innerHTML = '';
        const selected = new Set();

        spares.forEach(spare => {
            const cpuCls = spare.cpu_usage > 70 ? 'warn' : spare.cpu_usage > 50 ? 'medium' : 'good';
            const row    = document.createElement('div');
            row.className      = 'spare-row';
            row.dataset.nodeId = spare.node_id;
            row.innerHTML = `
                <label class="spare-select-label">
                    <input type="checkbox" class="spare-checkbox" value="${spare.node_id}" />
                    <div class="spare-info">
                        <span class="spare-name">${spare.node_name}</span>
                        <div class="spare-metrics">
                            <span class="spare-cpu ${cpuCls}">CPU ${spare.cpu_usage.toFixed(1)}%</span>
                            <span class="spare-mem">Mem ${spare.memory_usage.toFixed(1)}%</span>
                            <span class="spare-pods">${spare.pods?.length ?? 0} pods</span>
                        </div>
                        <div class="spare-cpu-bar"><div class="spare-cpu-fill ${cpuCls}" style="width:${Math.min(spare.cpu_usage,100)}%"></div></div>
                    </div>
                </label>
            `;
            const cb = row.querySelector('.spare-checkbox');
            cb.addEventListener('change', () => {
                if (cb.checked) selected.add(spare.node_id); else selected.delete(spare.node_id);
                row.classList.toggle('selected', cb.checked);
                confirmBtn.disabled = selected.size === 0;
            });
            listEl.appendChild(row);
        });

        confirmBtn.addEventListener('click', async () => {
            confirmBtn.disabled    = true;
            confirmBtn.textContent = 'Sending…';
            const selectedSpares = spares.filter(s => selected.has(s.node_id));
            const res = await fetch(`${API_BASE}/rectify-request`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    source_node_id:    sourceNode.node_id,
                    source_node_name:  sourceNode.node_name,
                    target_node_ids:   selectedSpares.map(s => s.node_id),
                    target_node_names: selectedSpares.map(s => s.node_name),
                    requested_by:      'dashboard_user',
                }),
            });
            const data = await res.json();
            modal.remove();
            if (data.status === 'ok') showSuccessToast('✅ Rectify request sent — awaiting admin OTP confirmation');
            else showSuccessToast(`❌ Request failed: ${data.error}`, 'error');
            await monitor.fetchNodes();
            await monitor.fetchRectifyRequests();
        });
    } catch (e) {
        listEl.innerHTML = `<p class="no-spares">Error: ${e.message}</p>`;
    }
}

// ============================================================
// OTP MODAL
// ============================================================

async function requestOtpAndShowModal(nodeId, nodeName, onSuccess) {
    try {
        // ── Step 1: generate OTP on backend (4-digit, 40s TTL) ───────────────
        const res  = await fetch(`${API_BASE}/admin/generate-otp/${nodeId}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
        });
        const data = await res.json();
        if (!res.ok) {
            // Fallback: node not yet escalated — try 6-digit OTP route
            const res2  = await fetch(`${API_BASE}/admin/request-otp/${nodeId}`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
            });
            const data2 = await res2.json();
            if (!res2.ok) { showSuccessToast(`OTP request failed: ${data2.error || data.error}`, 'error'); return; }
            // ── FIX: Do NOT pre-fill OTP — show it as hint only, user must type ──
            openOtpModal(nodeId, nodeName, data2.otp, onSuccess);
            return;
        }
        // ── FIX: Do NOT pre-fill OTP — show it as hint only, user must type ──
        openOtpModal(nodeId, nodeName, data.otp, onSuccess);
    } catch (e) {
        showSuccessToast('OTP request failed — is the server running?', 'error');
    }
}

async function openOtpModal(nodeId, nodeName, generatedOtp, onSuccess) {
    const modal        = document.getElementById('otp-modal');
    const modalName    = document.getElementById('modal-node-name');
    const otpInput     = document.getElementById('otp-input');
    const otpError     = document.getElementById('otp-error');
    const cancelBtn    = document.getElementById('cancel-btn');
    const closeBtn     = document.getElementById('close-modal');
    const nodePickerEl = document.getElementById('otp-node-picker');

    if (!modal) return;

    modalName.textContent = `Authorizing admin takeover for: ${nodeName}`;

    // ── FIX BUG 1: Clear input — user MUST type the OTP manually ─────────────
    // Show OTP as a clearly visible badge above the input field.
    otpInput.value = '';
    otpInput.placeholder = 'Type OTP here…';

    // Inject (or update) the OTP display badge just above the input
    let otpBadge = document.getElementById('otp-display-badge');
    if (!otpBadge) {
        otpBadge = document.createElement('div');
        otpBadge.id = 'otp-display-badge';
        otpBadge.style.cssText = `
            text-align: center;
            margin-bottom: 10px;
            padding: 10px 16px;
            background: #1a2a1a;
            border: 2px solid #22c55e;
            border-radius: 8px;
            font-size: 13px;
            color: #86efac;
        `;
        otpInput.parentNode.insertBefore(otpBadge, otpInput);
    }
    otpBadge.innerHTML = `Your OTP: <span style="font-size:28px;font-weight:900;letter-spacing:6px;color:#4ade80;font-family:monospace;">${generatedOtp}</span><br><span style="font-size:11px;color:#6b7280;">Valid for 40 seconds — type it in the box below</span>`;

    otpError.classList.add('hidden');
    modal.classList.remove('hidden');
    modal.style.display = 'flex';
    // Focus the input so admin can start typing immediately
    setTimeout(() => otpInput.focus(), 100);

    // ── Load spare nodes into picker ──────────────────────────────────────────
    const preselected   = _otpModalState.preselectedTargets || new Set();
    const adminSelected = new Set(preselected);

    if (nodePickerEl) {
        nodePickerEl.innerHTML = '<div class="loading-spares">Loading spare nodes…</div>';
        try {
            const res    = await fetch(`${API_BASE}/nodes`);
            const nodes  = await res.json();
            const spares = nodes.filter(n => n.is_spare);
            nodePickerEl.innerHTML = '';

            if (!spares.length) {
                nodePickerEl.innerHTML = '<p class="no-spares">No spare nodes available.</p>';
            } else {
                if (preselected.size > 0) {
                    const hint = document.createElement('p');
                    hint.className   = 'otp-picker-hint';
                    hint.textContent = `Node owner requested: ${spares
                        .filter(s => preselected.has(s.node_id))
                        .map(s => s.node_name).join(', ')}. You can change this.`;
                    nodePickerEl.appendChild(hint);
                }
                spares.forEach(spare => {
                    const cpuCls  = spare.cpu_usage > 70 ? 'warn' : spare.cpu_usage > 50 ? 'medium' : 'good';
                    const isPresel = preselected.has(spare.node_id);
                    const row = document.createElement('div');
                    row.className = `spare-row otp-spare-row${isPresel ? ' selected' : ''}`;
                    row.innerHTML = `
                        <label class="spare-select-label">
                            <input type="checkbox" class="spare-checkbox"
                                value="${spare.node_id}"
                                ${isPresel ? 'checked' : ''} />
                            <div class="spare-info">
                                <span class="spare-name">${spare.node_name}</span>
                                ${isPresel ? '<span class="presel-badge">Owner\'s choice</span>' : ''}
                                <div class="spare-metrics">
                                    <span class="spare-cpu ${cpuCls}">CPU ${spare.cpu_usage.toFixed(1)}%</span>
                                    <span class="spare-mem">Mem ${spare.memory_usage.toFixed(1)}%</span>
                                </div>
                                <div class="spare-cpu-bar">
                                    <div class="spare-cpu-fill ${cpuCls}" style="width:${Math.min(spare.cpu_usage,100)}%"></div>
                                </div>
                            </div>
                        </label>
                    `;
                    const cb = row.querySelector('.spare-checkbox');
                    if (isPresel) adminSelected.add(spare.node_id);
                    cb.addEventListener('change', () => {
                        if (cb.checked) adminSelected.add(spare.node_id);
                        else            adminSelected.delete(spare.node_id);
                        row.classList.toggle('selected', cb.checked);
                    });
                    nodePickerEl.appendChild(row);
                });
            }
        } catch (e) {
            nodePickerEl.innerHTML = `<p class="no-spares">Error loading nodes: ${e.message}</p>`;
        }
    }

    // ── Close handlers ────────────────────────────────────────────────────────
    const closeHandler = () => {
        modal.classList.add('hidden');
        modal.style.display = 'none';
        otpInput.value = '';
        otpInput.placeholder = 'Type OTP here...';
        const b = document.getElementById('otp-display-badge'); if (b) b.remove();
        _otpModalState.preselectedTargets = new Set();
        _otpModalState.reqId = null;
    };
    cancelBtn.onclick = closeHandler;
    closeBtn.onclick  = closeHandler;

    // ── Authorize button ──────────────────────────────────────────────────────
    const authBtn = document.getElementById('authorize-btn');
    const newBtn  = authBtn.cloneNode(true);
    authBtn.parentNode.replaceChild(newBtn, authBtn);

    newBtn.onclick = async () => {
        const otp = otpInput.value.trim();

        // Client-side guard: OTP must be entered
        if (!otp) {
            otpError.textContent = 'Please enter the OTP shown above.';
            otpError.classList.remove('hidden');
            otpInput.focus();
            return;
        }

        // Client-side guard: at least one spare must be selected
        if (adminSelected.size === 0) {
            otpError.textContent = 'Please select at least one spare node.';
            otpError.classList.remove('hidden');
            return;
        }

        newBtn.textContent = 'Authorizing…';
        newBtn.disabled    = true;
        otpError.classList.add('hidden');

        try {
            const spareIds  = Array.from(adminSelected);
            const primaryId = spareIds[0];

            // ── FIX BUG 1 + 2: Send OTP to backend — backend validates it ────
            // Backend STOP_WORKLOAD fires → pods_moved increments → never 0
            const res  = await fetch(`${API_BASE}/admin/authorize`, {
                method:  'POST',
                headers: { 'Content-Type': 'application/json' },
                body:    JSON.stringify({
                    node_id:         nodeId,
                    spare_id:        primaryId,
                    target_node_ids: spareIds,
                    otp:             otp,          // ← user-typed OTP sent here
                }),
            });
            const data = await res.json();

            if (res.ok) {
                closeHandler();
                dismissToast(nodeId);

                if (_otpModalState.reqId) {
                    await fetch(`${API_BASE}/rectify-requests/${_otpModalState.reqId}`, { method: 'DELETE' });
                }

                // Show real pod count + split detail across all chosen spare nodes
                const podCount    = data.pods_migrating ?? data.pods_being_split ?? 1;
                const splitDetail = data.split_detail || `${podCount} pod(s) migrating`;
                showSuccessToast(`✅ ${splitDetail}`);

                if (typeof onSuccess === 'function') onSuccess();
            } else {
                // Backend rejected: wrong OTP, expired, node not found, etc.
                otpError.textContent = data.error || 'Authorization failed. Check your OTP.';
                otpError.classList.remove('hidden');
                newBtn.textContent = 'Authorize & Migrate';
                newBtn.disabled    = false;
                otpInput.focus();
                otpInput.select();
            }
        } catch (e) {
            otpError.textContent = 'Server error. Please try again.';
            otpError.classList.remove('hidden');
            newBtn.textContent = 'Authorize & Migrate';
            newBtn.disabled    = false;
        }
    };
}

// ============================================================
// Success / Error toast (bottom bar)
// ============================================================
function showSuccessToast(message, type = 'success') {
    let bar = document.getElementById('status-bar');
    if (!bar) { bar = document.createElement('div'); bar.id = 'status-bar'; document.body.appendChild(bar); }
    bar.textContent = message;
    bar.className   = `status-bar ${type}`;
    bar.classList.add('visible');
    setTimeout(() => bar.classList.remove('visible'), 4000);
}

// ============================================================
// Timeline Panel
// ============================================================
function renderTimelinePanel(nodeId, nodeName, timeline) {
    let panel = document.getElementById('timeline-panel');
    if (!panel) {
        panel = document.createElement('div');
        panel.id        = 'timeline-panel';
        panel.className = 'timeline-panel';
        document.body.appendChild(panel);
    }
    if (!timeline?.length) {
        panel.innerHTML = `
            <div class="timeline-header">
                <h3>📋 Escalation Timeline — ${nodeName}</h3>
                <button onclick="document.getElementById('timeline-panel').remove()">✕</button>
            </div>
            <p style="padding:1rem;color:#888">No escalation events recorded.</p>
        `;
    } else {
        panel.innerHTML = `
            <div class="timeline-header">
                <h3>📋 Escalation Timeline — ${nodeName}</h3>
                <button onclick="document.getElementById('timeline-panel').remove()">✕</button>
            </div>
            <div class="timeline-body">
                ${timeline.map(m => `
                    <div class="timeline-item timeline-${m.type}">
                        <div class="timeline-time">${m.timeString}</div>
                        <div class="timeline-dot"></div>
                        <div class="timeline-content">
                            <div class="timeline-title">${m.milestone}</div>
                            <div class="timeline-desc">${m.description}</div>
                        </div>
                    </div>
                `).join('')}
            </div>
        `;
    }
    panel.classList.add('visible');
}

// ============================================================
// Event Filter, Theme Toggle, Bootstrap
// ============================================================
class EventFilter {
    constructor(monitor) {
        document.querySelectorAll('.filter-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                monitor.eventFilter = btn.dataset.filter;
                monitor.fetchEvents();
            });
        });
    }
}

function initThemeToggle() {
    const toggle = document.getElementById('theme-toggle');
    if (!toggle) return;
    if (localStorage.getItem('theme') === 'light') {
        document.body.classList.add('light-mode');
        toggle.checked = true;
    }
    toggle.addEventListener('change', () => {
        document.body.classList.toggle('light-mode', toggle.checked);
        localStorage.setItem('theme', toggle.checked ? 'light' : 'dark');
    });
}

document.addEventListener('DOMContentLoaded', () => {
    initThemeToggle();
    const monitor = new InfrastructureMonitor();
    new EventFilter(monitor);
    monitor.initialize();
});