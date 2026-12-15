/**
 * ScoutRacer Audience Scoreboard Controller
 * Stays synchronized with the Operator UI in real time via:
 *   1. BroadcastChannel('scoutracer_live') for instant cross-window updates
 *   2. /api/live-state & /api/results polling fallback (works across refreshes & profiles)
 */

(function () {
  'use strict';

  const { StorageClient, groupRowsIntoHeats, buildStandings } = window.ScoutRacerStorage;
  const storage = new StorageClient();

  const $ = (id) => document.getElementById(id);

  const state = {
    view: 'auto', // 'auto' | 'leaderboard' | 'recent'
    live: {
      eventName: 'Scout Buggy Race',
      decimalPlaces: 4,
      racePhase: 'idle',
      nextRaceNum: 1,
      gateMode: 'manual',
      countdown: null,
      raceStartedAt: null,
      lineup: [],
      currentHeat: null
    },
    allRows: [],
    lastServerUpdatedAt: null
  };

  let stopwatchTimerId = null;
  let channel = null;

  async function init() {
    bindControls();
    setupBroadcastChannel();

    await storage.init();
    await fetchAllFromServer();
    renderAll();

    // Gentle backup poll so refreshes or separate browser profiles always stay in sync
    setInterval(pollServerState, 1500);
  }

  function bindControls() {
    document.querySelectorAll('.sb-mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.view = btn.dataset.view;
        document.querySelectorAll('.sb-mode-btn').forEach((b) => {
          const active = b.dataset.view === state.view;
          b.classList.toggle('active', active);
          b.setAttribute('aria-selected', String(active));
        });
        $('view-auto').classList.toggle('hidden', state.view !== 'auto');
        $('view-leaderboard').classList.toggle('hidden', state.view !== 'leaderboard');
        $('view-recent').classList.toggle('hidden', state.view !== 'recent');
      });
    });

    $('btnFullscreen').addEventListener('click', async () => {
      try {
        if (!document.fullscreenElement) {
          await document.documentElement.requestFullscreen();
        } else {
          await document.exitFullscreen();
        }
      } catch (_) {}
    });

    document.addEventListener('fullscreenchange', () => {
      $('btnFullscreen').textContent = document.fullscreenElement ? '✕ Exit Fullscreen' : '⛶ Fullscreen';
    });
  }

  function setupBroadcastChannel() {
    if (typeof BroadcastChannel === 'undefined') return;
    channel = new BroadcastChannel('scoutracer_live');
    channel.onmessage = async (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'live-state' && msg.payload) {
        applyLiveState(msg.payload);
        if (msg.rows) {
          state.allRows = msg.rows;
        }
        renderAll();
      } else if (msg.type === 'results-updated') {
        if (Array.isArray(msg.rows)) {
          state.allRows = msg.rows;
          renderAll();
        } else {
          await refreshResults();
          renderAll();
        }
      }
    };
  }

  async function fetchAllFromServer() {
    try {
      const [{ settings }, resultsData] = await Promise.all([
        storage.loadSettings(),
        storage.loadResults()
      ]);
      state.live.eventName = settings.eventName || 'Scout Buggy Race';
      state.live.decimalPlaces = settings.decimalPlaces || 4;
      state.allRows = resultsData.rows || [];
    } catch (_) {}

    await pollServerState(true);
  }

  async function refreshResults() {
    try {
      const data = await storage.loadResults();
      state.allRows = data.rows || [];
    } catch (_) {}
  }

  async function pollServerState(forceResults = false) {
    if (!storage.serverAvailable) return;
    try {
      const res = await fetch('/api/live-state', { cache: 'no-store' });
      if (!res.ok) return;
      const liveData = await res.json();
      const changed = liveData && liveData.updatedAt && liveData.updatedAt !== state.lastServerUpdatedAt;
      if (changed || forceResults) {
        state.lastServerUpdatedAt = liveData.updatedAt || null;
        applyLiveState(liveData);
        await refreshResults();
        renderAll();
      }
    } catch (_) {}
  }

  function applyLiveState(incoming) {
    if (!incoming) return;
    const lineup = normalizeArray(incoming.lineup);
    let currentHeat = incoming.currentHeat || null;
    if (currentHeat && currentHeat.entries) {
      currentHeat = { ...currentHeat, entries: normalizeArray(currentHeat.entries) };
    }

    state.live = {
      ...state.live,
      ...incoming,
      lineup,
      currentHeat
    };

    syncStopwatch();
    renderCountdown();
  }

  function normalizeArray(val) {
    if (!val) return [];
    if (Array.isArray(val)) return val;
    if (typeof val === 'object' && Object.keys(val).length > 0) return [val];
    return [];
  }

  function syncStopwatch() {
    const sw = $('sbStopwatch');
    if (state.live.racePhase === 'racing') {
      sw.classList.remove('hidden');
      const startMs = state.live.raceStartedAt ? Number(state.live.raceStartedAt) : Date.now();
      if (!stopwatchTimerId) {
        stopwatchTimerId = setInterval(() => {
          const elapsed = Math.max(0, (Date.now() - startMs) / 1000);
          sw.textContent = `${elapsed.toFixed(2)} s`;
        }, 40);
      }
    } else {
      sw.classList.add('hidden');
      if (stopwatchTimerId) {
        clearInterval(stopwatchTimerId);
        stopwatchTimerId = null;
      }
    }
  }

  function renderCountdown() {
    const overlay = $('sbCountdownOverlay');
    const val = state.live.countdown;
    if (val === null || val === undefined || val === '') {
      overlay.classList.add('hidden');
      return;
    }
    $('sbCountdownValue').textContent = String(val);
    overlay.classList.remove('hidden');
  }

  function renderAll() {
    const decimals = Number(state.live.decimalPlaces) || 4;
    const heats = groupRowsIntoHeats(state.allRows);
    const standings = buildStandings(state.allRows);

    // Header
    $('sbEventTitle').textContent = state.live.eventName || 'Scout Buggy Race';
    const displayHeatNum =
      state.live.racePhase === 'finished' && state.live.currentHeat
        ? state.live.currentHeat.raceNumber
        : state.live.nextRaceNum || heats.length + 1;
    $('sbHeatTag').textContent = `Heat #${displayHeatNum}`;
    $('sbTotalHeatsTag').textContent = `${heats.length} ${heats.length === 1 ? 'Heat' : 'Heats'} Recorded`;

    renderPhasePill();
    renderMainStage(heats, decimals);
    renderSidebar(standings, decimals);
    renderFullLeaderboard(standings, decimals);
    renderRecentHeats(heats, decimals);
  }

  function renderPhasePill() {
    const pill = $('sbPhasePill');
    const text = $('sbPhaseText');
    const phase = state.live.racePhase || 'idle';
    pill.classList.remove('phase-idle', 'phase-armed', 'phase-racing', 'phase-finished');

    if (phase === 'armed') {
      pill.classList.add('phase-armed');
      text.textContent = 'Ready at Gate';
    } else if (phase === 'racing') {
      pill.classList.add('phase-racing');
      text.textContent = 'Racing!';
    } else if (phase === 'finished') {
      pill.classList.add('phase-finished');
      text.textContent = 'Official Results';
    } else if (state.live.lineup && state.live.lineup.length > 0) {
      pill.classList.add('phase-idle');
      text.textContent = 'Now Staging';
    } else {
      pill.classList.add('phase-idle');
      text.textContent = 'Standby';
    }
  }

  function renderMainStage(heats, decimals) {
    const banner = $('sbStageBanner');
    const kicker = $('sbStageKicker');
    const headline = $('sbStageHeadline');
    const standby = $('stageStandby');
    const lineupBox = $('stageLineup');
    const podiumBox = $('stagePodium');

    banner.classList.remove('state-idle', 'state-armed', 'state-racing', 'state-finished');
    standby.classList.add('hidden');
    lineupBox.classList.add('hidden');
    podiumBox.classList.add('hidden');

    const phase = state.live.racePhase || 'idle';
    const lineup = state.live.lineup || [];
    const nextNum = state.live.nextRaceNum || heats.length + 1;

    // 1. Heat Finished -> Official Podium!
    if (phase === 'finished' && state.live.currentHeat) {
      banner.classList.add('state-finished');
      const heat = state.live.currentHeat;
      const winner = (heat.entries || []).find((e) => Number(e.place) === 1);
      kicker.textContent = `HEAT #${heat.raceNumber} · OFFICIAL RESULTS`;
      headline.textContent = winner ? `🏆 Winner: ${winner.name}!` : `Heat #${heat.raceNumber} Complete`;
      renderPodiumRows(heat.entries || [], decimals);
      podiumBox.classList.remove('hidden');
      return;
    }

    // 2. Racing In Progress!
    if (phase === 'racing') {
      banner.classList.add('state-racing');
      kicker.textContent = `HEAT #${nextNum} · LIVE ON TRACK`;
      headline.textContent = '🏁 RACE IN PROGRESS!';
      renderLaneRows(lineup);
      lineupBox.classList.remove('hidden');
      return;
    }

    // 3. Armed at Gate!
    if (phase === 'armed') {
      banner.classList.add('state-armed');
      kicker.textContent = `HEAT #${nextNum} · TIMER ARMED`;
      headline.textContent = 'Drivers Ready — Watch the Start Gate!';
      renderLaneRows(lineup);
      lineupBox.classList.remove('hidden');
      return;
    }

    // 4. Staging with names typed in
    if (lineup.length > 0) {
      banner.classList.add('state-idle');
      kicker.textContent = `NEXT UP · HEAT #${nextNum}`;
      headline.textContent = 'Now Staging on Tracks 1 – 4';
      renderLaneRows(lineup);
      lineupBox.classList.remove('hidden');
      return;
    }

    // 5. Idle with no names yet: show most recent completed heat if one exists
    if (heats.length > 0) {
      const latest = heats[0];
      banner.classList.add('state-finished');
      const winner = latest.entries.find((e) => e.place === 1);
      kicker.textContent = `LATEST RESULT · HEAT #${latest.raceNumber}`;
      headline.textContent = winner ? `🏆 Winner: ${winner.name}` : `Heat #${latest.raceNumber} Results`;
      renderPodiumRows(latest.entries, decimals);
      podiumBox.classList.remove('hidden');
      return;
    }

    // 6. Fresh welcome screen before Heat #1
    banner.classList.add('state-idle');
    kicker.textContent = state.live.eventName || 'SCOUT BUGGY RACING';
    headline.textContent = 'Welcome Racers & Spectators!';
    standby.classList.remove('hidden');
  }

  function renderLaneRows(lineup) {
    const byTrack = new Map();
    lineup.forEach((r) => byTrack.set(Number(r.track), r.name));

    const html = [1, 2, 3, 4]
      .map((track) => {
        const name = byTrack.get(track);
        const isEmpty = !name;
        return `
          <div class="sb-lane-row t${track} ${isEmpty ? 'is-empty' : ''}">
            <span class="sb-lane-badge">Track ${track}</span>
            <span class="sb-lane-name">${isEmpty ? 'Empty Track' : escapeHtml(name)}</span>
          </div>
        `;
      })
      .join('');
    $('sbLanesList').innerHTML = html;
  }

  function renderPodiumRows(entries, decimals) {
    const validTimes = entries
      .map((e) => (e.time !== null && e.time !== undefined && e.time !== '' ? Number(e.time) : null))
      .filter((t) => t !== null && !Number.isNaN(t));
    const bestTime = validTimes.length > 0 ? Math.min(...validTimes) : null;

    const html = entries
      .map((entry) => {
        const place = entry.place !== null && entry.place !== undefined && entry.place !== '' ? Number(entry.place) : null;
        const timeNum = entry.time !== null && entry.time !== undefined && entry.time !== '' ? Number(entry.time) : null;
        const timeStr = timeNum !== null && !Number.isNaN(timeNum) ? `${timeNum.toFixed(decimals)} s` : 'DNF';

        let diffStr = '—';
        if (timeNum !== null && !Number.isNaN(timeNum) && bestTime !== null) {
          const diff = timeNum - bestTime;
          diffStr = diff <= 1e-6 ? '1ST' : `+${diff.toFixed(decimals)} s`;
        }

        return `
          <div class="sb-podium-row ${place === 1 ? 'place-1' : ''}">
            <div>${formatPlacePill(place)}</div>
            <div class="sb-podium-name">${escapeHtml(entry.name)}</div>
            <div class="sb-podium-track"><span class="sb-track-chip t${entry.track}">Track ${entry.track}</span></div>
            <div class="sb-podium-time">${timeStr}</div>
            <div class="sb-podium-diff">${diffStr}</div>
          </div>
        `;
      })
      .join('');

    $('sbPodiumList').innerHTML = html;
  }

  function renderSidebar(standings, decimals) {
    const fastest = standings.find((s) => s.bestTime !== null);
    if (fastest) {
      $('sbFastestTime').textContent = `${fastest.bestTime.toFixed(decimals)} s`;
      $('sbFastestRacer').textContent = fastest.name;
    } else {
      $('sbFastestTime').textContent = '—';
      $('sbFastestRacer').textContent = 'Waiting for first heat';
    }

    const top = standings.slice(0, 8);
    if (top.length === 0) {
      $('sbSideLeaderboardEmpty').classList.remove('hidden');
      $('sbSideLeaderboard').classList.add('hidden');
      $('sbSideLeaderboard').innerHTML = '';
      return;
    }

    $('sbSideLeaderboardEmpty').classList.add('hidden');
    $('sbSideLeaderboard').classList.remove('hidden');
    $('sbSideLeaderboard').innerHTML = top
      .map((s, idx) => {
        const best = s.bestTime !== null ? `${s.bestTime.toFixed(decimals)} s` : 'DNF';
        const rankLabel = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `#${idx + 1}`;
        return `
          <li class="sb-mini-row ${idx === 0 ? 'top-1' : ''}">
            <span class="sb-mini-rank">${rankLabel}</span>
            <span class="sb-mini-name">${escapeHtml(s.name)}</span>
            <span class="sb-mini-time">${best}</span>
          </li>
        `;
      })
      .join('');
  }

  function renderFullLeaderboard(standings, decimals) {
    if (standings.length === 0) {
      $('sbFullBoardEmpty').classList.remove('hidden');
      $('sbFullBoardWrap').classList.add('hidden');
      $('sbFullBoardBody').innerHTML = '';
      return;
    }

    $('sbFullBoardEmpty').classList.add('hidden');
    $('sbFullBoardWrap').classList.remove('hidden');
    $('sbFullBoardSub').textContent = `${standings.length} ${standings.length === 1 ? 'racer' : 'racers'} ranked by fastest single time`;

    $('sbFullBoardBody').innerHTML = standings
      .map((s, idx) => {
        const best = s.bestTime !== null ? `${s.bestTime.toFixed(decimals)} s` : '—';
        const avg = s.avgTime !== null ? `${s.avgTime.toFixed(decimals)} s` : '—';
        return `
          <tr class="${idx === 0 ? 'rank-1' : ''}">
            <td>${formatPlacePill(idx + 1)}</td>
            <td><strong>${escapeHtml(s.name)}</strong></td>
            <td class="col-num">${best}</td>
            <td class="col-num">${avg}</td>
            <td class="col-num">${s.wins}</td>
            <td class="col-num">${s.races}</td>
          </tr>
        `;
      })
      .join('');
  }

  function renderRecentHeats(heats, decimals) {
    if (heats.length === 0) {
      $('sbRecentEmpty').classList.remove('hidden');
      $('sbRecentGrid').classList.add('hidden');
      $('sbRecentGrid').innerHTML = '';
      return;
    }

    $('sbRecentEmpty').classList.add('hidden');
    $('sbRecentGrid').classList.remove('hidden');
    $('sbRecentGrid').innerHTML = heats
      .slice(0, 12)
      .map((heat) => {
        const when = heat.timestamp ? new Date(heat.timestamp).toLocaleTimeString() : '';
        const rowsHtml = heat.entries
          .map((e) => {
            const t = e.time !== null ? `${e.time.toFixed(decimals)} s` : 'DNF';
            const placeText = e.place === 1 ? '🥇 1st' : e.place === 2 ? '🥈 2nd' : e.place === 3 ? '🥉 3rd' : e.place ? `${e.place}th` : 'DNF';
            return `
              <div class="sb-recent-entry">
                <span><strong>${placeText}</strong></span>
                <span>${escapeHtml(e.name)}</span>
                <span><span class="sb-track-chip t${e.track}">T${e.track}</span></span>
                <span class="sb-recent-entry-time">${t}</span>
              </div>
            `;
          })
          .join('');

        return `
          <div class="sb-recent-card">
            <div class="sb-recent-card-head">
              <span>Heat #${heat.raceNumber}</span>
              <span class="sb-recent-time-label">${escapeHtml(when)}</span>
            </div>
            <div class="sb-recent-rows">${rowsHtml}</div>
          </div>
        `;
      })
      .join('');
  }

  function formatPlacePill(place) {
    if (place === 1) return '<span class="sb-place-pill p1">🥇 1st</span>';
    if (place === 2) return '<span class="sb-place-pill p2">🥈 2nd</span>';
    if (place === 3) return '<span class="sb-place-pill p3">🥉 3rd</span>';
    if (place && place >= 4) return `<span class="sb-place-pill">${place}th</span>`;
    return '<span class="sb-place-pill dnf">DNF</span>';
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  document.addEventListener('DOMContentLoaded', init);
})();
