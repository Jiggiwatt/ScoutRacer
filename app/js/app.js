/**
 * ScoutRacer Main Application Controller
 * Ties together:
 *   - 4-Track Racer Lineup (1 to 4 racers)
 *   - BestTrack "The Champ" Web Serial Driver & Simulator
 *   - Manual & Electronic Start Gate Release Framework
 *   - Live Finish Results, Race History, Leaderboard, and Configurable CSV Settings
 */

(function () {
  'use strict';

  const { ChampTimerDriver, buildRankedResults } = window.ScoutRacerChamp;
  const { GateController } = window.ScoutRacerGate;
  const { StorageClient, groupRowsIntoHeats, buildStandings } = window.ScoutRacerStorage;

  const storage = new StorageClient();

  const state = {
    activeTab: 'race',
    resultsSubview: 'heats',
    settings: null,
    allRows: [],
    currentHeat: null,
    activeLineup: [],
    racePhase: 'idle', // 'idle' | 'armed' | 'racing' | 'finished'
    raceStartedAt: null,
    countdownValue: null,
    searchQuery: ''
  };

  // Real-time BroadcastChannel for instant Audience Scoreboard updates
  const scoreboardChannel = typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel('scoutracer_live')
    : null;
  let scoreboardWindowRef = null;
  let livePostDebounceTimer = null;

  function buildLiveSnapshot() {
    const lineup = state.racePhase === 'armed' || state.racePhase === 'racing'
      ? state.activeLineup
      : getCurrentLineup();
    return {
      eventName: (state.settings && state.settings.eventName) || 'Scout Buggy Race',
      decimalPlaces: (state.settings && state.settings.decimalPlaces) || 4,
      racePhase: state.racePhase,
      nextRaceNum: getNextRaceNumber(),
      gateMode: (state.settings && state.settings.gateMode) || 'manual',
      countdown: state.countdownValue,
      raceStartedAt: state.raceStartedAt,
      lineup,
      currentHeat: state.currentHeat
    };
  }

  function publishLiveState(options = {}) {
    const snapshot = buildLiveSnapshot();
    if (scoreboardChannel) {
      scoreboardChannel.postMessage({
        type: 'live-state',
        payload: snapshot,
        rows: options.includeRows ? state.allRows : undefined
      });
    }

    if (!storage.serverAvailable) return;
    const sendNow = () => {
      fetch('/api/live-state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(snapshot)
      }).catch(() => {});
    };

    if (options.debounced) {
      clearTimeout(livePostDebounceTimer);
      livePostDebounceTimer = setTimeout(sendNow, 180);
    } else {
      clearTimeout(livePostDebounceTimer);
      sendNow();
    }
  }

  // --- DOM Shortcuts ---
  const $ = (id) => document.getElementById(id);

  // Initialize Timer Driver & Gate Controller
  const timer = new ChampTimerDriver({
    onLog: appendSerialLog,
    onConnectionChange: handleConnectionChange,
    onGateStateChange: handleGateStateChange,
    onRaceStarted: handleRaceStarted,
    onRaceResults: handleRaceResults,
    onError: (err) => showToast(`Timer error: ${err.message}`, 'error')
  });

  const gate = new GateController(timer, {
    onLog: appendSerialLog,
    onCountdown: handleCountdownTick,
    onGatePortChange: updateGatePortStatusUI
  });

  // =========================================================
  // Initialization
  // =========================================================
  async function init() {
    bindNavigation();
    bindConnectionControls();
    bindLineupControls();
    bindRaceControls();
    bindResultsControls();
    bindSettingsControls();
    bindDiagnosticsControls();

    if (!ChampTimerDriver.isWebSerialSupported()) {
      $('webSerialWarning').classList.remove('hidden');
    }

    const serverOk = await storage.init();
    if (!serverOk) {
      $('standaloneNotice').classList.remove('hidden');
    }

    const { settings, currentFileInfo, historyFileInfo } = await storage.loadSettings();
    state.settings = settings;
    applySettingsToUI(settings, currentFileInfo, historyFileInfo);

    await reloadResultsFromDisk();
    updateLineupUI();
    updateRaceControlsUI();
    publishLiveState({ includeRows: true });
  }

  async function reloadResultsFromDisk() {
    try {
      const { rows, fileInfo } = await storage.loadResults();
      state.allRows = rows;
      renderResultsTab();
      updateKnownRacersDatalist();
      updateNextRaceNumber();
      if (fileInfo) {
        updateFileStatusHints(fileInfo, storage.historyFileInfo);
      }
    } catch (err) {
      showToast(`Could not load race file: ${err.message}`, 'error');
    }
  }

  // =========================================================
  // Navigation
  // =========================================================
  function bindNavigation() {
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.tab;
        state.activeTab = target;
        document.querySelectorAll('.nav-tab').forEach((b) => {
          const isActive = b.dataset.tab === target;
          b.classList.toggle('active', isActive);
          b.setAttribute('aria-selected', String(isActive));
        });
        document.querySelectorAll('.tab-panel').forEach((panel) => {
          panel.classList.toggle('active', panel.id === `tab-${target}`);
        });
      });
    });
  }

  // =========================================================
  // Timer Connection & Simulator
  // =========================================================
  function bindConnectionControls() {
    const connectHandler = async () => {
      if (timer.mode === 'hardware') {
        await timer.disconnect();
        showToast('Timer disconnected.');
        return;
      }
      try {
        await timer.connectHardware({
          baudRate: state.settings.baudRate,
          decimalPlaces: state.settings.decimalPlaces
        });
        showToast('Connected to BestTrack "The Champ"!', 'success');
      } catch (err) {
        if (err && err.name === 'NotFoundError') {
          // User closed the COM port chooser dialog
          return;
        }
        showToast(err.message || 'Could not connect to COM port.', 'error');
      }
    };

    const simHandler = async () => {
      if (timer.isSimulated) {
        await timer.disconnect();
        showToast('Simulator Mode turned off.');
      } else {
        await timer.connectSimulator({ decimalPlaces: state.settings.decimalPlaces });
        showToast('Simulator Mode active — ready for practice races!', 'success');
      }
    };

    $('btnConnectTimer').addEventListener('click', connectHandler);
    $('btnHeroConnect').addEventListener('click', connectHandler);
    $('btnSimulatorToggle').addEventListener('click', simHandler);
    $('btnHeroSimulator').addEventListener('click', simHandler);

    $('btnOpenScoreboard').addEventListener('click', () => {
      if (scoreboardWindowRef && !scoreboardWindowRef.closed) {
        scoreboardWindowRef.focus();
      } else {
        scoreboardWindowRef = window.open(
          'scoreboard.html',
          'ScoutRacerScoreboard',
          'width=1280,height=760,menubar=no,toolbar=no,location=no,status=no'
        );
      }
      publishLiveState({ includeRows: true });
      showToast('Audience Scoreboard opened — drag it to your external display and click Fullscreen!');
    });
  }

  function handleConnectionChange(info) {
    const pill = $('timerStatusPill');
    const text = $('timerStatusText');
    const connectBtn = $('btnConnectTimer');
    const simBtn = $('btnSimulatorToggle');
    const hero = $('connectHero');

    pill.classList.remove('disconnected', 'connected', 'simulator');
    simBtn.classList.remove('active-sim');

    if (info.mode === 'hardware') {
      pill.classList.add('connected');
      text.textContent = info.firmware || 'BestTrack Connected';
      connectBtn.textContent = 'Disconnect';
      hero.classList.add('hidden');
    } else if (info.mode === 'simulator') {
      pill.classList.add('simulator');
      text.textContent = 'Simulator Mode';
      connectBtn.textContent = 'Connect Timer';
      simBtn.classList.add('active-sim');
      hero.classList.add('hidden');
    } else {
      pill.classList.add('disconnected');
      text.textContent = 'Timer Disconnected';
      connectBtn.textContent = 'Connect Timer';
      hero.classList.remove('hidden');
      $('gateSwitchPill').classList.add('hidden');
      if (state.racePhase === 'armed' || state.racePhase === 'racing') {
        state.racePhase = 'idle';
      }
    }

    updateRaceControlsUI();
  }

  function handleGateStateChange(gateState) {
    const pill = $('gateSwitchPill');
    if (!timer.isConnected || gateState === 'unknown') {
      pill.classList.add('hidden');
      return;
    }
    pill.classList.remove('hidden');
    pill.textContent = gateState === 'closed' ? 'Start Gate: Closed (Ready)' : 'Start Gate: Open';
  }

  // =========================================================
  // Step 1: Racer Lineup (Tracks 1 to 4)
  // =========================================================
  function bindLineupControls() {
    for (let track = 1; track <= 4; track++) {
      const input = $(`racerInput${track}`);
      input.addEventListener('input', () => {
        if (state.racePhase === 'finished') {
          state.racePhase = 'idle';
        }
        updateLineupUI();
        updateRaceControlsUI();
        publishLiveState({ debounced: true });
      });
    }

    $('btnClearLanes').addEventListener('click', () => {
      for (let track = 1; track <= 4; track++) {
        $(`racerInput${track}`).value = '';
      }
      if (state.racePhase === 'finished') {
        state.racePhase = 'idle';
      }
      updateLineupUI();
      updateRaceControlsUI();
      publishLiveState();
      $('racerInput1').focus();
    });

    $('btnRotateLanes').addEventListener('click', () => {
      const vals = [1, 2, 3, 4].map((t) => $(`racerInput${t}`).value);
      if (vals.every((v) => !v.trim())) return;
      // Rotate right: Track 1->2, 2->3, 3->4, 4->1
      $(`racerInput1`).value = vals[3];
      $(`racerInput2`).value = vals[0];
      $(`racerInput3`).value = vals[1];
      $(`racerInput4`).value = vals[2];
      if (state.racePhase === 'finished') {
        state.racePhase = 'idle';
      }
      updateLineupUI();
      updateRaceControlsUI();
      publishLiveState();
      showToast('Rotated racers to the next track.');
    });
  }

  function getCurrentLineup() {
    const lineup = [];
    for (let track = 1; track <= 4; track++) {
      const name = $(`racerInput${track}`).value.trim();
      if (name) {
        lineup.push({ track, name });
      }
    }
    return lineup;
  }

  function setLineupInputsDisabled(disabled) {
    for (let track = 1; track <= 4; track++) {
      $(`racerInput${track}`).disabled = disabled;
    }
    $('btnRotateLanes').disabled = disabled;
    $('btnClearLanes').disabled = disabled;
  }

  function updateLineupUI() {
    let activeCount = 0;
    for (let track = 1; track <= 4; track++) {
      const val = $(`racerInput${track}`).value.trim();
      const card = document.querySelector(`.track-card[data-track="${track}"]`);
      const badge = $(`trackState${track}`);
      const isActive = val.length > 0;
      if (isActive) activeCount++;
      card.classList.toggle('is-active', isActive);
      badge.textContent = isActive ? 'Active' : 'Empty';
    }
    $('activeCountPill').textContent = `${activeCount} of 4 tracks active`;
  }

  function updateKnownRacersDatalist() {
    const names = new Set();
    for (const row of state.allRows) {
      if (row.RacerName && row.RacerName.trim()) {
        names.add(row.RacerName.trim());
      }
    }
    const list = $('knownRacersList');
    list.innerHTML = '';
    Array.from(names)
      .sort((a, b) => a.localeCompare(b))
      .forEach((name) => {
        const opt = document.createElement('option');
        opt.value = name;
        list.appendChild(opt);
      });
  }

  // =========================================================
  // Step 2 & 3: Start Race, Capture Results, Save to CSV
  // =========================================================
  function bindRaceControls() {
    $('btnStartRace').addEventListener('click', startOrArmRace);
    $('btnReleaseGate').addEventListener('click', triggerElectronicGate);
    $('btnSimulateDrop').addEventListener('click', () => timer.simulateGateRelease());
    $('btnForceFinish').addEventListener('click', async () => {
      try {
        await timer.forceFinish();
        showToast('Force-finish sent to timer.');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
    $('btnCancelRace').addEventListener('click', cancelCurrentRace);
    $('btnAbortCountdown').addEventListener('click', () => gate.abortCountdown());

    $('btnPrepareNextHeat').addEventListener('click', () => {
      state.racePhase = 'idle';
      state.raceStartedAt = null;
      updateRaceControlsUI();
      publishLiveState();
      $('racerInput1').focus();
    });

    $('btnDiscardLastHeat').addEventListener('click', async () => {
      if (!state.currentHeat) return;
      const raceNum = state.currentHeat.raceNumber;
      const confirmed = window.confirm(`Discard Heat #${raceNum} and remove it from the CSV file?`);
      if (!confirmed) return;
      try {
        const res = await storage.deleteRace(state.currentHeat.raceId);
        state.allRows = res.rows;
        state.currentHeat = null;
        state.racePhase = 'idle';
        state.raceStartedAt = null;
        renderCurrentHeatResults(null);
        renderResultsTab();
        updateNextRaceNumber();
        updateRaceControlsUI();
        publishLiveState({ includeRows: true });
        if (res.fileInfo) updateFileStatusHints(res.fileInfo, storage.historyFileInfo);
        showToast(`Heat #${raceNum} removed from CSV.`);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  async function startOrArmRace() {
    const lineup = getCurrentLineup();
    if (lineup.length === 0) {
      showToast('Enter at least 1 racer name before starting a race.', 'error');
      return;
    }
    if (!timer.isConnected) {
      showToast('Connect your BestTrack timer or turn on Simulator Mode first.', 'error');
      return;
    }

    state.activeLineup = lineup;
    const activeLanes = lineup.map((r) => r.track);

    try {
      await timer.armForRace(activeLanes, {
        trackCount: state.settings.trackCount || 4,
        autoMaskEmptyLanes: state.settings.autoMaskEmptyLanes,
        pollGateSwitch: state.settings.pollGateSwitch,
        decimalPlaces: state.settings.decimalPlaces
      });
      state.racePhase = 'armed';
      state.raceStartedAt = null;
      updateRaceControlsUI();
      publishLiveState();
    } catch (err) {
      state.racePhase = 'idle';
      state.raceStartedAt = null;
      updateRaceControlsUI();
      publishLiveState();
      showToast(`Could not arm timer: ${err.message}`, 'error');
    }
  }

  async function triggerElectronicGate() {
    if (state.racePhase !== 'armed') return;
    try {
      $('btnReleaseGate').disabled = true;
      await gate.triggerElectronicRelease(state.settings);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      $('btnReleaseGate').disabled = false;
    }
  }

  async function cancelCurrentRace() {
    gate.abortCountdown();
    try {
      await timer.resetTimer();
    } catch (_) {}
    state.racePhase = 'idle';
    state.raceStartedAt = null;
    state.countdownValue = null;
    updateRaceControlsUI();
    publishLiveState();
    showToast('Race cancelled and timer reset.');
  }

  function handleCountdownTick(value) {
    state.countdownValue = value === undefined ? null : value;
    const overlay = $('countdownOverlay');
    if (value === null || value === undefined) {
      overlay.classList.add('hidden');
      publishLiveState();
      return;
    }
    $('countdownNumber').textContent = String(value);
    overlay.classList.remove('hidden');
    publishLiveState();
  }

  function handleRaceStarted() {
    state.racePhase = 'racing';
    state.raceStartedAt = Date.now();
    updateRaceControlsUI();
    publishLiveState();
  }

  async function handleRaceResults(parsedEntries, rawLine) {
    // Fallback if results arrive unexpectedly without arming
    const lineup = state.activeLineup.length > 0 ? state.activeLineup : getCurrentLineup();
    if (lineup.length === 0) {
      // Create placeholder labels if timer fired without names
      parsedEntries.forEach((e) => lineup.push({ track: e.lane, name: `Track ${e.lane}` }));
    }

    const ranked = buildRankedResults(lineup, parsedEntries);
    const raceNumber = getNextRaceNumber();
    const nowIso = new Date().toISOString();
    const raceId = `R${raceNumber}-${Date.now()}`;
    const sourceLabel = timer.isSimulated ? 'Simulator' : 'BestTrack The Champ';

    const csvRows = ranked.map((entry) => ({
      RaceId: raceId,
      RaceNumber: raceNumber,
      Timestamp: nowIso,
      EventName: state.settings.eventName || 'Scout Buggy Race',
      Track: entry.track,
      RacerName: entry.name,
      Place: entry.place !== null ? entry.place : '',
      TimeSeconds: entry.time !== null ? entry.time.toFixed(state.settings.decimalPlaces || 4) : '',
      Status: entry.status,
      GateMode: state.settings.gateMode || 'manual',
      Source: sourceLabel
    }));

    const heatObj = {
      raceId,
      raceNumber,
      timestamp: nowIso,
      eventName: state.settings.eventName,
      gateMode: state.settings.gateMode,
      source: sourceLabel,
      rawLine,
      entries: ranked
    };

    state.currentHeat = heatObj;
    state.racePhase = 'finished';
    state.raceStartedAt = null;

    renderCurrentHeatResults(heatObj);
    updateRaceControlsUI();
    publishLiveState();

    try {
      const saved = await storage.appendRaceResults(csvRows);
      state.allRows = saved.rows;
      renderResultsTab();
      updateKnownRacersDatalist();
      updateNextRaceNumber();
      publishLiveState({ includeRows: true });
      if (saved.fileInfo) {
        updateFileStatusHints(saved.fileInfo, storage.historyFileInfo);
      }
      const shortFile = getFileBasename(state.settings.currentRaceFile);
      $('lastSaveBadge').textContent = `Saved Heat #${raceNumber} → ${shortFile}`;
      $('lastSaveBadge').classList.remove('hidden');
      showToast(`Heat #${raceNumber} finished and saved!`, 'success');
    } catch (err) {
      showToast(`Results captured, but CSV save failed: ${err.message}`, 'error');
    }
  }

  function updateRaceControlsUI() {
    const lineup = getCurrentLineup();
    const hasRacers = lineup.length > 0;
    const isElectronic = state.settings && state.settings.gateMode === 'electronic';

    $('gateModePill').textContent = isElectronic ? 'Gate Mode: Electronic' : 'Gate Mode: Manual';

    const banner = $('raceStatusBanner');
    const icon = $('raceStatusIcon');
    const headline = $('raceStatusHeadline');
    const detail = $('raceStatusDetail');

    const btnStart = $('btnStartRace');
    const btnRelease = $('btnReleaseGate');
    const btnSimDrop = $('btnSimulateDrop');
    const btnForce = $('btnForceFinish');
    const btnCancel = $('btnCancelRace');

    banner.classList.remove('state-idle', 'state-armed', 'state-racing', 'state-finished');
    btnStart.classList.add('hidden');
    btnRelease.classList.add('hidden');
    btnSimDrop.classList.add('hidden');
    btnForce.classList.add('hidden');
    btnCancel.classList.add('hidden');

    const isRunning = state.racePhase === 'armed' || state.racePhase === 'racing';
    setLineupInputsDisabled(isRunning);

    if (state.racePhase === 'armed') {
      banner.classList.add('state-armed');
      icon.textContent = isElectronic ? '⚡' : '✋';
      headline.textContent = isElectronic
        ? 'Timer Armed — Ready for Electronic Release'
        : 'Timer Armed — Release the Start Gate!';
      detail.textContent = isElectronic
        ? 'All buggies staged? Click "Release Start Gate" below to drop the gate.'
        : 'Pull the physical start gate latch to start the heat. Times will appear automatically.';

      if (isElectronic) {
        btnRelease.classList.remove('hidden');
      } else if (timer.isSimulated) {
        btnSimDrop.classList.remove('hidden');
      }
      btnForce.classList.remove('hidden');
      btnCancel.classList.remove('hidden');
      return;
    }

    if (state.racePhase === 'racing') {
      banner.classList.add('state-racing');
      icon.textContent = '🏎️';
      headline.textContent = 'RACE IN PROGRESS!';
      detail.textContent = 'Waiting for all active buggies to cross the finish line...';
      btnForce.classList.remove('hidden');
      btnCancel.classList.remove('hidden');
      return;
    }

    if (state.racePhase === 'finished') {
      banner.classList.add('state-finished');
      icon.textContent = '🏁';
      const winner = state.currentHeat && state.currentHeat.entries.find((e) => e.place === 1);
      headline.textContent = winner
        ? `Heat #${state.currentHeat.raceNumber} Complete — Winner: ${winner.name}!`
        : `Heat #${state.currentHeat ? state.currentHeat.raceNumber : ''} Complete!`;
      detail.textContent = 'Update or rotate the names above whenever you are ready for the next heat.';
      btnStart.classList.remove('hidden');
      btnStart.textContent = isElectronic ? 'Arm Timer for Next Heat' : 'Arm Timer & Start Next Heat';
      btnStart.disabled = !timer.isConnected || !hasRacers;
      return;
    }

    // Idle
    banner.classList.add('state-idle');
    icon.textContent = '🚦';
    if (!timer.isConnected) {
      headline.textContent = 'Timer Not Connected';
      detail.textContent = 'Click "Connect Timer" or "Simulator" at the top to begin.';
    } else if (!hasRacers) {
      headline.textContent = 'Ready to Line Up';
      detail.textContent = 'Type 1 to 4 racer names in Step 1 above to enable Start Race.';
    } else {
      headline.textContent = `Ready to Race (${lineup.length} ${lineup.length === 1 ? 'buggy' : 'buggies'} lined up)`;
      detail.textContent = isElectronic
        ? 'Click "Arm Timer" to prepare BestTrack "The Champ" for electronic gate release.'
        : 'Click "Arm Timer & Start Race" to prepare BestTrack "The Champ" and wait for the start gate.';
    }
    btnStart.classList.remove('hidden');
    btnStart.textContent = isElectronic ? 'Arm Timer' : 'Arm Timer & Start Race';
    btnStart.disabled = !timer.isConnected || !hasRacers;
  }

  function renderCurrentHeatResults(heat) {
    const empty = $('currentResultsEmpty');
    const wrap = $('currentResultsTableWrap');
    const body = $('currentResultsBody');
    const title = $('currentResultsTitle');
    const discardBtn = $('btnDiscardLastHeat');
    const nextBtn = $('btnPrepareNextHeat');

    if (!heat) {
      empty.classList.remove('hidden');
      wrap.classList.add('hidden');
      discardBtn.classList.add('hidden');
      nextBtn.classList.add('hidden');
      $('lastSaveBadge').classList.add('hidden');
      title.textContent = 'Race Results';
      body.innerHTML = '';
      return;
    }

    empty.classList.add('hidden');
    wrap.classList.remove('hidden');
    discardBtn.classList.remove('hidden');
    nextBtn.classList.remove('hidden');
    title.textContent = `Heat #${heat.raceNumber} Results`;

    const decimals = (state.settings && state.settings.decimalPlaces) || 4;
    const winningTime = heat.entries.find((e) => e.time !== null)?.time ?? null;

    body.innerHTML = heat.entries
      .map((entry) => {
        const rowClass = entry.place === 1 ? 'place-1' : '';
        const placeHtml = formatPlaceBadge(entry.place);
        const timeText = entry.time !== null ? `${entry.time.toFixed(decimals)} s` : 'DNF';
        let diffText = '—';
        if (entry.time !== null && winningTime !== null) {
          const diff = entry.time - winningTime;
          diffText = diff <= 1e-6 ? 'Leader' : `+${diff.toFixed(decimals)} s`;
        }
        return `
          <tr class="${rowClass}">
            <td class="col-place">${placeHtml}</td>
            <td class="col-name"><strong>${escapeHtml(entry.name)}</strong></td>
            <td class="col-track"><span class="track-chip t${entry.track}">Track ${entry.track}</span></td>
            <td class="col-time"><span class="time-value">${timeText}</span></td>
            <td class="col-diff"><span class="diff-value">${diffText}</span></td>
          </tr>
        `;
      })
      .join('');
  }

  function getNextRaceNumber() {
    let maxNum = 0;
    for (const row of state.allRows) {
      const n = Number(row.RaceNumber) || 0;
      if (n > maxNum) maxNum = n;
    }
    return maxNum + 1;
  }

  function updateNextRaceNumber() {
    const heats = groupRowsIntoHeats(state.allRows);
    $('navRaceCount').textContent = String(heats.length);
    $('nextRaceNumberPill').textContent = `Next: Heat #${getNextRaceNumber()}`;
  }

  // =========================================================
  // Tab 2: Results History & Standings Leaderboard
  // =========================================================
  function bindResultsControls() {
    document.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.resultsSubview = btn.dataset.subview;
        document.querySelectorAll('.seg-btn').forEach((b) => {
          b.classList.toggle('active', b.dataset.subview === state.resultsSubview);
        });
        $('subview-heats').classList.toggle('hidden', state.resultsSubview !== 'heats');
        $('subview-standings').classList.toggle('hidden', state.resultsSubview !== 'standings');
      });
    });

    $('resultsSearchInput').addEventListener('input', (e) => {
      state.searchQuery = e.target.value.trim().toLowerCase();
      renderResultsTab();
    });

    $('btnPrintResults').addEventListener('click', () => {
      $('printEventTitle').textContent = `${state.settings.eventName || 'Scout Buggy Race'} — Results`;
      $('printMetaLine').textContent = `Printed ${new Date().toLocaleString()} · File: ${getFileBasename(state.settings.currentRaceFile)}`;
      window.print();
    });

    $('btnDownloadCsv').addEventListener('click', () => {
      const fileName = getFileBasename(state.settings.currentRaceFile) || 'scout_race_results.csv';
      storage.downloadCsvCopy(state.allRows, fileName);
    });

    $('btnOpenResultsFolder').addEventListener('click', () => {
      storage.openFolder(state.settings.currentRaceFile);
    });
  }

  function renderResultsTab() {
    const decimals = (state.settings && state.settings.decimalPlaces) || 4;
    const heats = groupRowsIntoHeats(state.allRows);
    const standings = buildStandings(state.allRows);

    // KPI Cards
    $('kpiTotalRaces').textContent = String(heats.length);
    $('kpiTotalRuns').textContent = String(state.allRows.length);
    const fastest = standings.find((s) => s.bestTime !== null);
    if (fastest) {
      $('kpiFastestTime').textContent = `${fastest.bestTime.toFixed(decimals)} s`;
      $('kpiFastestRacer').textContent = fastest.name;
    } else {
      $('kpiFastestTime').textContent = '—';
      $('kpiFastestRacer').textContent = 'No finished races yet';
    }
    if (state.settings) {
      $('kpiCurrentFileName').textContent = getFileBasename(state.settings.currentRaceFile);
      $('kpiCurrentFilePath').textContent = state.settings.currentRaceFile;
    }

    // Filter by search
    const q = state.searchQuery;
    const filteredHeats = q
      ? heats.filter((h) => h.entries.some((e) => e.name.toLowerCase().includes(q)))
      : heats;

    // Render Heats
    const heatsList = $('heatsList');
    if (filteredHeats.length === 0) {
      $('historyEmpty').classList.remove('hidden');
      heatsList.innerHTML = '';
    } else {
      $('historyEmpty').classList.add('hidden');
      heatsList.innerHTML = filteredHeats
        .map((heat) => {
          const when = heat.timestamp ? new Date(heat.timestamp).toLocaleString() : '';
          const rowsHtml = heat.entries
            .map((e) => {
              const t = e.time !== null ? `${e.time.toFixed(decimals)} s` : 'DNF';
              return `
                <tr>
                  <td class="col-place">${formatPlaceBadge(e.place)}</td>
                  <td><strong>${escapeHtml(e.name)}</strong></td>
                  <td><span class="track-chip t${e.track}">Track ${e.track}</span></td>
                  <td class="col-time"><span class="time-value">${t}</span></td>
                </tr>
              `;
            })
            .join('');

          return `
            <div class="heat-card">
              <div class="heat-card-header">
                <div>
                  <span class="heat-title">Heat #${heat.raceNumber}</span>
                  <span class="heat-meta"> · ${escapeHtml(when)}${heat.source ? ' · ' + escapeHtml(heat.source) : ''}</span>
                </div>
                <button class="btn btn-ghost btn-sm no-print" data-delete-race="${escapeHtml(heat.raceId)}">Delete</button>
              </div>
              <table class="results-table">
                <tbody>${rowsHtml}</tbody>
              </table>
            </div>
          `;
        })
        .join('');

      heatsList.querySelectorAll('[data-delete-race]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const raceId = btn.dataset.deleteRace;
          if (!window.confirm('Remove this heat from the current CSV file?')) return;
          try {
            const res = await storage.deleteRace(raceId);
            state.allRows = res.rows;
            if (state.currentHeat && state.currentHeat.raceId === raceId) {
              state.currentHeat = null;
              renderCurrentHeatResults(null);
            }
            renderResultsTab();
            updateNextRaceNumber();
            publishLiveState({ includeRows: true });
            if (res.fileInfo) updateFileStatusHints(res.fileInfo, storage.historyFileInfo);
            showToast('Heat deleted from CSV.');
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });
    }

    // Render Standings
    const filteredStandings = q
      ? standings.filter((s) => s.name.toLowerCase().includes(q))
      : standings;

    if (filteredStandings.length === 0) {
      $('standingsEmpty').classList.remove('hidden');
      $('standingsTableWrap').classList.add('hidden');
      $('standingsBody').innerHTML = '';
    } else {
      $('standingsEmpty').classList.add('hidden');
      $('standingsTableWrap').classList.remove('hidden');
      $('standingsBody').innerHTML = filteredStandings
        .map((s, idx) => {
          const best = s.bestTime !== null ? `${s.bestTime.toFixed(decimals)} s` : '—';
          const avg = s.avgTime !== null ? `${s.avgTime.toFixed(decimals)} s` : '—';
          return `
            <tr>
              <td class="col-place">${formatPlaceBadge(idx + 1)}</td>
              <td><strong>${escapeHtml(s.name)}</strong></td>
              <td class="col-num"><span class="time-value">${best}</span></td>
              <td class="col-num"><span class="diff-value">${avg}</span></td>
              <td class="col-num">${s.wins}</td>
              <td class="col-num">${s.races}</td>
            </tr>
          `;
        })
        .join('');
    }
  }

  // =========================================================
  // Tab 3: Settings (CSV Files, Gate Framework, Timer)
  // =========================================================
  function bindSettingsControls() {
    const updateModeCards = () => {
      const isElec = $('gateModeElectronic').checked;
      $('modeCardManual').classList.toggle('selected', !isElec);
      $('modeCardElectronic').classList.toggle('selected', isElec);
      $('electronicSettingsPanel').classList.toggle('hidden', !isElec);
    };

    const updateTriggerFields = () => {
      const trig = $('settingElectronicTrigger').value;
      const isAscii = trig === 'ascii';
      $('pulseDurationGroup').classList.toggle('hidden', isAscii);
      $('asciiCommandGroup').classList.toggle('hidden', !isAscii);
    };

    $('gateModeManual').addEventListener('change', updateModeCards);
    $('gateModeElectronic').addEventListener('change', updateModeCards);
    $('settingElectronicTrigger').addEventListener('change', updateTriggerFields);

    // Native Windows File Pickers for Current Race File & Historical Results File
    $('btnBrowseCurrentFile').addEventListener('click', async () => {
      try {
        const res = await storage.browseCsvFile({
          mode: 'save',
          initialPath: $('settingCurrentRaceFile').value,
          title: 'Select or Create Current Race Results CSV File'
        });
        if (!res.cancelled && res.path) {
          $('settingCurrentRaceFile').value = res.path;
        }
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    $('btnBrowseHistoricalFile').addEventListener('click', async () => {
      try {
        const res = await storage.browseCsvFile({
          mode: 'save',
          initialPath: $('settingHistoricalFile').value,
          title: 'Select or Create Historical Results CSV File'
        });
        if (!res.cancelled && res.path) {
          $('settingHistoricalFile').value = res.path;
        }
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    $('btnOpenCurrentFolder').addEventListener('click', () => {
      storage.openFolder($('settingCurrentRaceFile').value);
    });
    $('btnOpenHistoricalFolder').addEventListener('click', () => {
      storage.openFolder($('settingHistoricalFile').value);
    });

    // Dedicated Electronic Gate Port & Test Button
    $('btnConnectGatePort').addEventListener('click', async () => {
      if (gate.hasDedicatedGatePort) {
        await gate.disconnectDedicatedGatePort();
        showToast('Dedicated gate COM port disconnected.');
        return;
      }
      try {
        await gate.connectDedicatedGatePort(state.settings.baudRate);
        showToast('Separate electronic gate port connected!', 'success');
      } catch (err) {
        if (err && err.name === 'NotFoundError') return;
        showToast(err.message, 'error');
      }
    });

    $('btnTestGateRelease').addEventListener('click', async () => {
      if (!window.confirm('Send a test electronic gate trigger pulse now? Make sure the track is clear.')) {
        return;
      }
      const previewSettings = readSettingsFromForm();
      try {
        await gate.triggerElectronicRelease(previewSettings, { skipCountdown: true });
        showToast('Electronic gate test trigger completed!', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Save Settings Form
    $('settingsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const updated = readSettingsFromForm();
      if (!updated.currentRaceFile) {
        showToast('Current Race File path cannot be empty.', 'error');
        return;
      }
      if (!updated.historicalResultsFile) {
        showToast('Historical Results File path cannot be empty.', 'error');
        return;
      }

      try {
        const prevCurrentFile = state.settings.currentRaceFile;
        const { settings, currentFileInfo, historyFileInfo } = await storage.saveSettings(updated);
        state.settings = settings;
        applySettingsToUI(settings, currentFileInfo, historyFileInfo);
        updateRaceControlsUI();

        if (prevCurrentFile !== settings.currentRaceFile) {
          await reloadResultsFromDisk();
          state.currentHeat = null;
          renderCurrentHeatResults(null);
          publishLiveState({ includeRows: true });
          showToast('Settings saved and switched to the selected race file!', 'success');
        } else {
          renderResultsTab();
          publishLiveState({ includeRows: true });
          showToast('Settings saved!', 'success');
        }
        $('settingsSavedNotice').textContent = `Saved at ${new Date().toLocaleTimeString()}`;
      } catch (err) {
        showToast(`Could not save settings: ${err.message}`, 'error');
      }
    });
  }

  function readSettingsFromForm() {
    const pulseRaw = parseInt($('settingElectronicPulseMs').value, 10);
    const pulseClamped = Number.isNaN(pulseRaw) ? 300 : Math.min(1000, Math.max(50, pulseRaw));
    return {
      eventName: $('settingEventName').value.trim() || 'Scout Buggy Race',
      currentRaceFile: $('settingCurrentRaceFile').value.trim(),
      historicalResultsFile: $('settingHistoricalFile').value.trim(),
      gateMode: $('gateModeElectronic').checked ? 'electronic' : 'manual',
      electronicTriggerType: $('settingElectronicTrigger').value,
      electronicPulseMs: pulseClamped,
      electronicCommand: $('settingElectronicCommand').value.trim() || 'S',
      electronicCountdown: $('settingElectronicCountdown').checked,
      baudRate: parseInt($('settingBaudRate').value, 10) || 9600,
      decimalPlaces: parseInt($('settingDecimalPlaces').value, 10) || 4,
      autoMaskEmptyLanes: $('settingAutoMask').checked,
      pollGateSwitch: $('settingPollGate').checked,
      trackCount: 4
    };
  }

  function applySettingsToUI(s, currentFileInfo, historyFileInfo) {
    $('headerEventName').textContent = `${s.eventName || 'Scout Buggy Race'} · BestTrack "The Champ"`;
    $('settingEventName').value = s.eventName || 'Scout Buggy Race';
    $('settingCurrentRaceFile').value = s.currentRaceFile || '';
    $('settingHistoricalFile').value = s.historicalResultsFile || '';

    const isElectronic = s.gateMode === 'electronic';
    $('gateModeManual').checked = !isElectronic;
    $('gateModeElectronic').checked = isElectronic;
    $('modeCardManual').classList.toggle('selected', !isElectronic);
    $('modeCardElectronic').classList.toggle('selected', isElectronic);
    $('electronicSettingsPanel').classList.toggle('hidden', !isElectronic);

    $('settingElectronicTrigger').value = s.electronicTriggerType || 'dtr';
    $('settingElectronicPulseMs').value = s.electronicPulseMs || 300;
    $('settingElectronicCommand').value = s.electronicCommand || 'S';
    $('settingElectronicCountdown').checked = s.electronicCountdown !== false;

    const isAscii = (s.electronicTriggerType || 'dtr') === 'ascii';
    $('pulseDurationGroup').classList.toggle('hidden', isAscii);
    $('asciiCommandGroup').classList.toggle('hidden', !isAscii);

    $('settingBaudRate').value = String(s.baudRate || 9600);
    $('settingDecimalPlaces').value = String(s.decimalPlaces || 4);
    $('settingAutoMask').checked = s.autoMaskEmptyLanes !== false;
    $('settingPollGate').checked = s.pollGateSwitch !== false;

    updateFileStatusHints(currentFileInfo, historyFileInfo);
  }

  function updateFileStatusHints(currentInfo, historyInfo) {
    if (currentInfo) {
      $('currentFileStatusHint').textContent = currentInfo.exists
        ? `Active CSV file (${currentInfo.raceCount || 0} heats · ${currentInfo.rowCount || 0} racer rows). Changing this file loads its races immediately.`
        : 'File will be created automatically with CSV headers when saved.';
    }
    if (historyInfo) {
      $('historicalFileStatusHint').textContent = historyInfo.exists
        ? `Ready for future historical features (${historyInfo.raceCount || 0} archived heats · ${historyInfo.rowCount || 0} rows).`
        : 'File will be created automatically when saved (reserved for future historical features).';
    }
  }

  function updateGatePortStatusUI(connected) {
    $('dedicatedGatePortStatus').textContent = connected ? 'Separate Gate Port Connected' : 'Using Timer Port';
    $('btnConnectGatePort').textContent = connected ? 'Disconnect Gate Port' : 'Connect Separate Gate Port';
  }

  // =========================================================
  // Serial Diagnostics & Raw Terminal
  // =========================================================
  function bindDiagnosticsControls() {
    document.querySelectorAll('[data-diag-cmd]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const cmd = btn.dataset.diagCmd;
        try {
          await timer.sendCommand(cmd);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    const sendCustom = async () => {
      const input = $('diagCustomInput');
      const cmd = input.value.trim();
      if (!cmd) return;
      try {
        await timer.sendCommand(cmd);
        input.value = '';
      } catch (err) {
        showToast(err.message, 'error');
      }
    };

    $('btnDiagSend').addEventListener('click', sendCustom);
    $('diagCustomInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        sendCustom();
      }
    });

    $('btnClearLog').addEventListener('click', () => {
      $('serialLog').innerHTML = '';
    });
  }

  function appendSerialLog(direction, message) {
    const log = $('serialLog');
    if (!log) return;
    const entry = document.createElement('div');
    const time = new Date().toLocaleTimeString();
    const prefix = direction === 'tx' ? 'TX →' : direction === 'rx' ? 'RX ←' : direction === 'err' ? 'ERR!' : 'SYS ';
    entry.className = `log-entry log-${direction}`;
    entry.textContent = `[${time}] ${prefix} ${message}`;
    log.appendChild(entry);
    // Keep last 200 entries
    while (log.children.length > 200) {
      log.removeChild(log.firstChild);
    }
    log.scrollTop = log.scrollHeight;
  }

  // =========================================================
  // Helpers
  // =========================================================
  function formatPlaceBadge(place) {
    if (place === 1) return '<span class="place-badge p1">🥇 1st</span>';
    if (place === 2) return '<span class="place-badge p2">🥈 2nd</span>';
    if (place === 3) return '<span class="place-badge p3">🥉 3rd</span>';
    if (place && place >= 4) return `<span class="place-badge p4">${place}th</span>`;
    return '<span class="place-badge dnf">DNF</span>';
  }

  function getFileBasename(filePath) {
    if (!filePath) return '';
    const parts = filePath.split(/[/\\]/);
    return parts[parts.length - 1] || filePath;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(message, type = 'default') {
    const container = $('toastContainer');
    const el = document.createElement('div');
    el.className = `toast ${type === 'success' ? 'toast-success' : type === 'error' ? 'toast-error' : ''}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3600);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
