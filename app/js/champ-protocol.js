/**
 * BestTrack "The Champ" / eTekGadget SmartLine Serial Protocol Driver & Simulator
 * Based on the open-source DerbyNet (jeffpiazza/derbynet) and eTekGadget SmartLine protocol.
 *
 * Standard Serial Parameters: 9600 baud, 8 data bits, no parity, 1 stop bit (8N1)
 * Commands end with <CR> (\r). Responses end with <CR><LF> (\r\n).
 *
 * Key Runtime Commands:
 *   v\r      -> Query firmware version
 *   r\r      -> Reset timer
 *   om0\r    -> Unmask all lanes (make all lanes active)
 *   om1..4\r -> Mask (disable) specific unused lane 1..4
 *   rs\r     -> Read start gate switch (0 = open, 1 = closed/ready)
 *   rg\r     -> Arm timer to automatically transmit finish results when heat completes
 *   ra\r     -> Force-finish current heat and immediately return results
 */

(function (global) {
  'use strict';

  const LANE_LETTERS_UPPER = 'ABCDEFGH';
  const LANE_LETTERS_LOWER = 'abcdefgh';

  /**
   * Parse a single raw line from BestTrack "The Champ" / SmartLine into lane results.
   * Supports letter lanes (A=, B=, a=, b=), numeric lanes (1=, 2=), and all place suffixes:
   *   - Letters: a/A=1st, b/B=2nd, c/C=3rd, d/D=4th ... h/H=8th
   *   - Symbols: !=1st, "=2nd, #=3rd, $=4th ... (=8th
   *   - Digits:  1..8
   *
   * Example inputs:
   *   "1=4.5383d 2=2.9203c 3=1.4607b 4=0.0000a"
   *   "A=2.8415! B=2.9102\" C=3.1040# D=3.4122$"
   *   "1=2.8415a 2=2.9102b 3=0.0000 4=9.9999"
   *
   * @param {string} rawLine
   * @returns {Array<{lane: number, time: number|null, rawTime: string, placeHint: number|null, dnf: boolean}>|null}
   */
  function parseChampResultLine(rawLine) {
    if (!rawLine || typeof rawLine !== 'string') return null;
    const trimmed = rawLine.trim();
    if (!trimmed.includes('=')) return null;

    // Match tokens like 1=4.5383d, 4=0.0000a, A=2.8415!, 2=2.9102"
    const tokenRegex = /([A-Ha-h1-8])\s*=\s*(\d+\.\d+|\d+)([^\s,]*)/g;
    const entries = [];
    let match;

    while ((match = tokenRegex.exec(trimmed)) !== null) {
      const laneToken = match[1];
      const timeStr = match[2];
      const suffix = match[3] || '';

      let laneNum = null;
      if (laneToken >= '1' && laneToken <= '8') {
        laneNum = parseInt(laneToken, 10);
      } else if (LANE_LETTERS_UPPER.includes(laneToken)) {
        laneNum = LANE_LETTERS_UPPER.indexOf(laneToken) + 1;
      } else if (LANE_LETTERS_LOWER.includes(laneToken)) {
        laneNum = LANE_LETTERS_LOWER.indexOf(laneToken) + 1;
      }

      if (!laneNum) continue;

      const parsedTime = parseFloat(timeStr);

      // Parse placement suffix BEFORE DNF check:
      // In relative / no-start-switch mode, The Champ reports 1st place as "0.0000a" (or "0.0000!").
      // A true DNF/masked lane has no place character (e.g. "0.0000" or "9.9999").
      let placeHint = null;
      if (suffix.length > 0) {
        const ch = suffix[0];
        const code = ch.charCodeAt(0);
        if (code >= 33 && code <= 40) {
          // '!' (33) -> 1st, '"' (34) -> 2nd, '#' (35) -> 3rd, '$' (36) -> 4th...
          placeHint = code - 32;
        } else if (ch >= 'a' && ch <= 'h') {
          // 'a' -> 1st, 'b' -> 2nd, 'c' -> 3rd, 'd' -> 4th...
          placeHint = LANE_LETTERS_LOWER.indexOf(ch) + 1;
        } else if (ch >= 'A' && ch <= 'H') {
          placeHint = LANE_LETTERS_UPPER.indexOf(ch) + 1;
        } else if (ch >= '1' && ch <= '8') {
          placeHint = parseInt(ch, 10);
        }
      }

      // Treat NaN or >= 9.999 as DNF.
      // Treat 0.0000 as DNF ONLY if there is NO valid finish place indicator (e.g. "0.0000a" is valid 1st place).
      const isDnf =
        Number.isNaN(parsedTime) ||
        parsedTime < 0 ||
        parsedTime >= 9.999 ||
        (parsedTime === 0 && placeHint === null);

      entries.push({
        lane: laneNum,
        time: isDnf ? null : parsedTime,
        rawTime: timeStr,
        placeHint: isDnf ? null : placeHint,
        dnf: isDnf
      });
    }

    if (entries.length === 0) return null;
    return entries;
  }

  /**
   * Combine parsed timer entries with the active racer lineup (tracks 1..4),
   * sort finishers by time (breaking ties with timer placeHint if present),
   * assign 1st/2nd/3rd/4th places, and mark any active racer who didn't finish as DNF.
   *
   * @param {Array<{track: number, name: string}>} activeLineup
   * @param {Array<{lane: number, time: number|null, placeHint?: number|null, dnf: boolean}>} parsedEntries
   * @returns {Array<{track: number, name: string, time: number|null, place: number|null, status: string}>}
   */
  function buildRankedResults(activeLineup, parsedEntries) {
    const byLane = new Map();
    for (const entry of parsedEntries) {
      byLane.set(entry.lane, entry);
    }

    const combined = activeLineup.map((racer) => {
      const hit = byLane.get(racer.track);
      const finished = hit && !hit.dnf && hit.time !== null;
      return {
        track: racer.track,
        name: racer.name,
        time: finished ? hit.time : null,
        placeHint: finished && hit.placeHint ? hit.placeHint : null,
        place: null,
        status: finished ? 'Finished' : 'DNF'
      };
    });

    // Sort finishers ascending by time, then timer placeHint, then track number
    const finishers = combined
      .filter((r) => r.time !== null)
      .sort((a, b) => {
        if (Math.abs(a.time - b.time) > 1e-6) return a.time - b.time;
        if (a.placeHint !== null && b.placeHint !== null && a.placeHint !== b.placeHint) {
          return a.placeHint - b.placeHint;
        }
        return a.track - b.track;
      });

    // Standard competition ranking (1, 2, 2, 4 for exact ties)
    let currentPlace = 0;
    let prevTime = null;
    finishers.forEach((racer, idx) => {
      if (prevTime === null || Math.abs(racer.time - prevTime) > 1e-6) {
        currentPlace = idx + 1;
        prevTime = racer.time;
      }
      racer.place = currentPlace;
    });

    // Return finishers in rank order followed by any DNF racers by track
    const dnfs = combined
      .filter((r) => r.time === null)
      .sort((a, b) => a.track - b.track);

    return [...finishers, ...dnfs];
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Unified BestTrack "The Champ" Hardware + Simulator Driver
   */
  class ChampTimerDriver {
    constructor(callbacks = {}) {
      this.onLog = callbacks.onLog || (() => {});
      this.onConnectionChange = callbacks.onConnectionChange || (() => {});
      this.onGateStateChange = callbacks.onGateStateChange || (() => {});
      this.onRaceStarted = callbacks.onRaceStarted || (() => {});
      this.onRaceResults = callbacks.onRaceResults || (() => {});
      this.onError = callbacks.onError || (() => {});

      this.mode = 'disconnected'; // 'disconnected' | 'hardware' | 'simulator'
      this.port = null;
      this.reader = null;
      this.writer = null;
      this.readLoopActive = false;
      this.lineBuffer = '';
      this.firmwareVersion = '';

      this.gateState = 'unknown'; // 'closed' | 'open' | 'unknown'
      this.raceState = 'idle';    // 'idle' | 'armed' | 'racing'
      this.rgSent = false;
      this.awaitingInitialGateCheck = false;
      this.initialGateTimeoutId = null;
      this.activeLanes = [];
      this.pollTimerId = null;
      this.simTimeoutId = null;
      this.decimalPlaces = 4;
    }

    static isWebSerialSupported() {
      return typeof navigator !== 'undefined' && 'serial' in navigator;
    }

    get isConnected() {
      return this.mode === 'hardware' || this.mode === 'simulator';
    }

    get isSimulated() {
      return this.mode === 'simulator';
    }

    async connectHardware(options = {}) {
      if (!ChampTimerDriver.isWebSerialSupported()) {
        throw new Error('Web Serial API is not supported in this browser. Please open ScoutRacer in Microsoft Edge or Google Chrome.');
      }

      if (this.mode !== 'disconnected') {
        await this.disconnect();
      }

      const baudRate = Number(options.baudRate) || 9600;
      this.decimalPlaces = Number(options.decimalPlaces) || 4;

      const port = await navigator.serial.requestPort();
      await port.open({
        baudRate,
        dataBits: 8,
        stopBits: 1,
        parity: 'none',
        flowControl: 'none'
      });

      this.port = port;
      this.mode = 'hardware';
      this.lineBuffer = '';
      this.firmwareVersion = 'BestTrack The Champ (Connected)';
      this.gateState = 'unknown';
      this.raceState = 'idle';

      // Listen for unexpected USB unplug
      this._handleDisconnectEvent = () => {
        this.onLog('sys', 'Serial port disconnected (cable unplugged).');
        this.disconnect();
      };
      port.addEventListener('disconnect', this._handleDisconnectEvent);

      this._startReadLoop();
      this.onLog('sys', `Connected to COM port at ${baudRate} baud (8N1).`);
      this.onConnectionChange({
        mode: this.mode,
        firmware: this.firmwareVersion,
        portInfo: port.getInfo ? port.getInfo() : {}
      });

      // Gentle handshake: query firmware version
      try {
        await delay(150);
        await this.sendCommand('v');
      } catch (err) {
        this.onLog('sys', `Handshake note: ${err.message}`);
      }
    }

    async connectSimulator(options = {}) {
      if (this.mode !== 'disconnected') {
        await this.disconnect();
      }
      this.decimalPlaces = Number(options.decimalPlaces) || 4;
      this.mode = 'simulator';
      this.firmwareVersion = 'The Champ Timer (Simulator Mode)';
      this.gateState = 'closed';
      this.raceState = 'idle';

      this.onLog('sys', 'Simulator Mode enabled — generating realistic BestTrack "The Champ" serial data.');
      this.onConnectionChange({
        mode: this.mode,
        firmware: this.firmwareVersion,
        portInfo: { simulated: true }
      });
      this.onGateStateChange('closed');
    }

    async disconnect() {
      this._stopGatePolling();
      this._clearInitialGateTimeout();
      if (this.simTimeoutId) {
        clearTimeout(this.simTimeoutId);
        this.simTimeoutId = null;
      }
      this.readLoopActive = false;

      if (this.reader) {
        try { await this.reader.cancel(); } catch (_) {}
        try { this.reader.releaseLock(); } catch (_) {}
        this.reader = null;
      }
      if (this.writer) {
        try { this.writer.releaseLock(); } catch (_) {}
        this.writer = null;
      }
      if (this.port) {
        try {
          if (this._handleDisconnectEvent) {
            this.port.removeEventListener('disconnect', this._handleDisconnectEvent);
          }
          await this.port.close();
        } catch (_) {}
        this.port = null;
      }

      const wasConnected = this.mode !== 'disconnected';
      this.mode = 'disconnected';
      this.raceState = 'idle';
      this.gateState = 'unknown';
      this.firmwareVersion = '';

      if (wasConnected) {
        this.onLog('sys', 'Timer disconnected.');
      }
      this.onConnectionChange({ mode: 'disconnected', firmware: '', portInfo: null });
    }

    async _startReadLoop() {
      if (!this.port || !this.port.readable) return;
      this.readLoopActive = true;
      const decoder = new TextDecoder();

      while (this.port && this.port.readable && this.readLoopActive) {
        this.reader = this.port.readable.getReader();
        try {
          while (this.readLoopActive) {
            const { value, done } = await this.reader.read();
            if (done) break;
            if (value) {
              const text = decoder.decode(value, { stream: true });
              this._ingestText(text);
            }
          }
        } catch (err) {
          if (this.readLoopActive) {
            this.onLog('err', `Serial read error: ${err.message}`);
            this.onError(err);
          }
        } finally {
          try { this.reader.releaseLock(); } catch (_) {}
          this.reader = null;
        }
      }
    }

    _ingestText(chunk) {
      this.lineBuffer += chunk;
      // Split on \r\n, \n, or \r
      const parts = this.lineBuffer.split(/\r\n|\n|\r/);
      this.lineBuffer = parts.pop() || '';
      for (const raw of parts) {
        const line = raw.trim();
        if (line.length > 0) {
          this._handleIncomingLine(line);
        }
      }
    }

    _handleIncomingLine(line) {
      this.onLog('rx', line);

      // 1. Check for race result line (e.g. 1=4.5383d 2=2.9203c 3=1.4607b 4=0.0000a)
      const parsed = parseChampResultLine(line);
      if (parsed && parsed.length > 0) {
        this._stopGatePolling();
        this._clearInitialGateTimeout();
        this.raceState = 'idle';
        this.rgSent = false;
        this.onRaceResults(parsed, line);
        return;
      }

      // 2. Check for start switch response to 'rs' (0 = open / inactive, 1 = closed / ready)
      if (line === '0' || line === '1') {
        const nextGateState = line === '1' ? 'closed' : 'open';
        const prevGateState = this.gateState;
        this.gateState = nextGateState;
        if (nextGateState !== prevGateState) {
          this.onGateStateChange(nextGateState);
        }

        // Handle initial gate switch check when arming:
        // IMPORTANT: On BestTrack "The Champ", sending 'rs' AFTER 'rg' cancels 'rg'!
        // So we ONLY poll 'rs' BEFORE sending 'rg'. Once gate opens (or is already open),
        // we stop polling 'rs' and send 'rg' as the final command.
        if (this.raceState === 'armed' && this.awaitingInitialGateCheck) {
          this.awaitingInitialGateCheck = false;
          this._clearInitialGateTimeout();
          if (nextGateState === 'closed') {
            this.onLog('sys', 'Start gate switch is closed (1) — waiting for gate drop before sending rg.');
            this._startGatePolling();
          } else {
            this.onLog('sys', 'Start gate switch is open (0) — arming auto-results (rg) now. (Close start gate switch for full elapsed times.)');
            this._sendRgOnce();
          }
          return;
        }

        // If armed with a closed start switch and the gate just opened (1 -> 0):
        // Immediately stop polling 'rs', send 'rg' as the final command, and enter racing state!
        if (this.raceState === 'armed' && nextGateState === 'open') {
          this._stopGatePolling();
          this.raceState = 'racing';
          this.onLog('sys', 'Start gate opened — sending rg and waiting for finish results!');
          this._sendRgOnce();
          this.onRaceStarted();
        }
        return;
      }

      // 3. Firmware version response (e.g., SmartLine / Champ / Copyright / Version)
      if (/champ|smartline|etek|srm|ver|v\d/i.test(line)) {
        this.firmwareVersion = line;
        this.onConnectionChange({
          mode: this.mode,
          firmware: this.firmwareVersion,
          portInfo: this.port && this.port.getInfo ? this.port.getInfo() : {}
        });
      }
    }

    async sendCommand(cmd) {
      if (this.mode === 'disconnected') {
        throw new Error('Timer is not connected.');
      }

      this.onLog('tx', cmd);

      if (this.mode === 'simulator') {
        this._handleSimulatedCommand(cmd);
        return;
      }

      if (!this.port || !this.port.writable) {
        throw new Error('Serial port is not writable.');
      }

      const encoder = new TextEncoder();
      const writer = this.port.writable.getWriter();
      try {
        await writer.write(encoder.encode(cmd + '\r'));
      } finally {
        writer.releaseLock();
      }
    }

    /**
     * Prepare BestTrack "The Champ" for a new heat:
     * Reset timer, unmask all lanes, mask empty lanes (if enabled),
     * then either watch the closed start switch before sending rg, or send rg immediately.
     *
     * CRITICAL PROTOCOL RULE: Never send 'rs' (or any other command) AFTER 'rg' —
     * on BestTrack "The Champ", a subsequent command cancels the pending 'rg' auto-result wait!
     */
    async armForRace(activeLanes, options = {}) {
      this._stopGatePolling();
      this._clearInitialGateTimeout();
      if (this.simTimeoutId) {
        clearTimeout(this.simTimeoutId);
        this.simTimeoutId = null;
      }

      this.activeLanes = [...activeLanes];
      this.rgSent = false;
      this.awaitingInitialGateCheck = false;
      const trackCount = Number(options.trackCount) || 4;
      const autoMask = options.autoMaskEmptyLanes !== false;
      const pollGate = options.pollGateSwitch !== false;
      this.decimalPlaces = Number(options.decimalPlaces) || 4;

      // 1. Reset timer
      await this.sendCommand('r');
      await delay(100);

      // 2. Unmask all lanes
      await this.sendCommand('om0');
      await delay(80);

      // 3. Mask unused lanes so The Champ finishes right after active buggies cross
      if (autoMask) {
        for (let lane = 1; lane <= trackCount; lane++) {
          if (!this.activeLanes.includes(lane)) {
            await this.sendCommand(`om${lane}`);
            await delay(60);
          }
        }
      }

      this.raceState = 'armed';

      // 4. Arm auto-results (rg) cleanly without ever colliding with 'rs' polling:
      if (this.mode === 'hardware' && pollGate) {
        // Check start switch state ONCE before sending rg
        this.awaitingInitialGateCheck = true;
        await this.sendCommand('rs');
        // Safety fallback: if timer doesn't reply to 'rs' within 600ms, arm 'rg' immediately
        this.initialGateTimeoutId = setTimeout(() => {
          this.initialGateTimeoutId = null;
          if (this.raceState === 'armed' && this.awaitingInitialGateCheck) {
            this.awaitingInitialGateCheck = false;
            this.onLog('sys', 'No start switch response — arming auto-results (rg) directly.');
            this._sendRgOnce();
          }
        }, 600);
      } else {
        await this._sendRgOnce();
      }
    }

    async _sendRgOnce() {
      if (this.rgSent || !this.isConnected) return;
      this.rgSent = true;
      try {
        await this.sendCommand('rg');
      } catch (err) {
        this.rgSent = false;
        this.onLog('err', `Could not send rg: ${err.message}`);
      }
    }

    _clearInitialGateTimeout() {
      if (this.initialGateTimeoutId) {
        clearTimeout(this.initialGateTimeoutId);
        this.initialGateTimeoutId = null;
      }
    }

    async forceFinish() {
      this._stopGatePolling();
      this._clearInitialGateTimeout();
      this.awaitingInitialGateCheck = false;
      this.rgSent = false;
      if (this.mode === 'simulator') {
        if (this.simTimeoutId) {
          clearTimeout(this.simTimeoutId);
          this.simTimeoutId = null;
        }
        this.onLog('tx', 'ra');
        this._emitSimulatedResults(true);
        return;
      }
      await this.sendCommand('ra');
    }

    async resetTimer() {
      this._stopGatePolling();
      this._clearInitialGateTimeout();
      this.awaitingInitialGateCheck = false;
      this.rgSent = false;
      if (this.simTimeoutId) {
        clearTimeout(this.simTimeoutId);
        this.simTimeoutId = null;
      }
      this.raceState = 'idle';
      if (this.isConnected) {
        await this.sendCommand('r');
      }
    }

    /**
     * Trigger simulated gate release (used in Simulator Mode for both manual & electronic testing)
     */
    simulateGateRelease() {
      if (this.mode !== 'simulator') return;
      if (this.raceState !== 'armed') return;

      this.gateState = 'open';
      this.raceState = 'racing';
      this.onGateStateChange('open');
      this.onLog('rx', '0');
      this.onLog('sys', 'Simulated start gate released — buggies rolling!');
      this.onRaceStarted();

      // Realistic buggy run time: ~2.6s to ~3.4s
      const runDurationMs = 2400 + Math.floor(Math.random() * 1000);
      this.simTimeoutId = setTimeout(() => {
        this.simTimeoutId = null;
        this._emitSimulatedResults(false);
        // Reset simulated gate back to closed shortly after finish
        setTimeout(() => {
          if (this.mode === 'simulator') {
            this.gateState = 'closed';
            this.onGateStateChange('closed');
          }
        }, 800);
      }, runDurationMs);
    }

    _handleSimulatedCommand(cmd) {
      const c = cmd.trim().toLowerCase();
      if (c === 'v') {
        setTimeout(() => this._handleIncomingLine('The Champ Timer v4.2 (Simulated)'), 60);
      } else if (c === 'rs') {
        const val = this.gateState === 'closed' ? '1' : '0';
        setTimeout(() => this._handleIncomingLine(val), 40);
      } else if (c === 'r') {
        this.gateState = 'closed';
        this.onGateStateChange('closed');
      } else if (c === 'ra') {
        this._emitSimulatedResults(true);
      }
    }

    _emitSimulatedResults(isForcedFinish) {
      const lanes = this.activeLanes.length > 0 ? this.activeLanes : [1, 2, 3, 4];
      const decimals = Math.min(5, Math.max(3, this.decimalPlaces || 4));
      const baseTime = 2.65 + Math.random() * 0.45;

      // Generate realistic finish times for active lanes
      const rawTimes = lanes.map((lane, idx) => {
        // On forced finish, simulate last lane DNF if > 1 car
        if (isForcedFinish && lanes.length > 1 && idx === lanes.length - 1) {
          return { lane, time: 0 };
        }
        const spread = Math.random() * 0.42;
        return { lane, time: Number((baseTime + spread).toFixed(decimals)) };
      });

      // Rank finishers to assign Champ place symbols (! " # $)
      const sorted = rawTimes
        .filter((x) => x.time > 0)
        .sort((a, b) => a.time - b.time);

      const placeSymbols = ['!', '"', '#', '$', '%', '&'];
      const placeByLane = new Map();
      sorted.forEach((item, idx) => {
        placeByLane.set(item.lane, placeSymbols[idx] || '');
      });

      const tokens = [];
      for (let lane = 1; lane <= 4; lane++) {
        const letter = LANE_LETTERS_UPPER[lane - 1];
        const found = rawTimes.find((r) => r.lane === lane);
        if (found && found.time > 0) {
          const sym = placeByLane.get(lane) || '';
          tokens.push(`${letter}=${found.time.toFixed(decimals)}${sym}`);
        } else if (found) {
          tokens.push(`${letter}=${(0).toFixed(decimals)}`);
        }
      }

      const rawLine = tokens.join(' ');
      this._handleIncomingLine(rawLine);
    }

    _startGatePolling() {
      this._stopGatePolling();
      this.pollTimerId = setInterval(async () => {
        if (this.mode !== 'hardware' || this.raceState !== 'armed' || this.rgSent) {
          this._stopGatePolling();
          return;
        }
        try {
          await this.sendCommand('rs');
        } catch (_) {
          this._stopGatePolling();
        }
      }, 250);
    }

    _stopGatePolling() {
      if (this.pollTimerId) {
        clearInterval(this.pollTimerId);
        this.pollTimerId = null;
      }
    }
  }

  global.ScoutRacerChamp = {
    ChampTimerDriver,
    parseChampResultLine,
    buildRankedResults
  };
})(window);
