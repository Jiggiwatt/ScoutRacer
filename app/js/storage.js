/**
 * ScoutRacer Storage & CSV Client
 * Talks to the local PowerShell server (server.ps1) to persist settings and read/write
 * user-selected CSV files on disk, with an automatic browser fallback if opened standalone.
 */

(function (global) {
  'use strict';

  const CSV_HEADERS = [
    'RaceId',
    'RaceNumber',
    'Timestamp',
    'EventName',
    'Track',
    'RacerName',
    'Place',
    'TimeSeconds',
    'Status',
    'GateMode',
    'Source'
  ];

  const DEFAULT_SETTINGS = {
    eventName: 'Scout Buggy Race',
    currentRaceFile: 'data\\current_race_results.csv',
    historicalResultsFile: 'data\\historical_results.csv',
    gateMode: 'manual',
    electronicTriggerType: 'dtr',
    electronicPulseMs: 300,
    electronicCommand: 'S',
    electronicCountdown: true,
    baudRate: 9600,
    decimalPlaces: 4,
    autoMaskEmptyLanes: true,
    pollGateSwitch: true,
    trackCount: 4
  };

  const LOCAL_SETTINGS_KEY = 'scoutracer_settings_v1';
  const LOCAL_RESULTS_KEY = 'scoutracer_results_v1';

  /**
   * PowerShell 5.1 ConvertTo-Json serializes 1-item arrays as a single object.
   * Always normalize API rows into a clean JS Array.
   */
  function normalizeRows(maybeArray) {
    if (!maybeArray) return [];
    if (Array.isArray(maybeArray)) return maybeArray;
    if (typeof maybeArray === 'object' && Object.keys(maybeArray).length > 0) {
      return [maybeArray];
    }
    return [];
  }

  function escapeCsv(value) {
    if (value === null || value === undefined) return '';
    const s = String(value);
    if (s.includes('"') || s.includes(',') || s.includes('\n') || s.includes('\r')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  }

  function rowsToCsvString(rows) {
    const lines = [CSV_HEADERS.join(',')];
    for (const row of rows) {
      lines.push(CSV_HEADERS.map((h) => escapeCsv(row[h])).join(','));
    }
    return lines.join('\r\n') + '\r\n';
  }

  /**
   * Group flat CSV rows into heats ordered newest-first.
   */
  function groupRowsIntoHeats(rows) {
    const map = new Map();
    for (const row of rows) {
      const raceId = row.RaceId || `race-${row.RaceNumber || '0'}`;
      if (!map.has(raceId)) {
        map.set(raceId, {
          raceId,
          raceNumber: Number(row.RaceNumber) || 0,
          timestamp: row.Timestamp || '',
          eventName: row.EventName || '',
          gateMode: row.GateMode || 'manual',
          source: row.Source || '',
          entries: []
        });
      }
      map.get(raceId).entries.push({
        track: Number(row.Track) || 0,
        name: row.RacerName || '',
        place: row.Place !== '' && row.Place !== null && row.Place !== undefined ? Number(row.Place) : null,
        time: row.TimeSeconds !== '' && row.TimeSeconds !== null && row.TimeSeconds !== undefined ? Number(row.TimeSeconds) : null,
        status: row.Status || 'Finished'
      });
    }

    const heats = Array.from(map.values());
    for (const heat of heats) {
      heat.entries.sort((a, b) => {
        if (a.place !== null && b.place !== null) return a.place - b.place;
        if (a.place !== null) return -1;
        if (b.place !== null) return 1;
        return a.track - b.track;
      });
    }
    heats.sort((a, b) => b.raceNumber - a.raceNumber);
    return heats;
  }

  /**
   * Compute per-racer standings across all heats in the current race file.
   */
  function buildStandings(rows) {
    const byRacer = new Map();
    for (const row of rows) {
      const name = (row.RacerName || '').trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (!byRacer.has(key)) {
        byRacer.set(key, {
          name,
          races: 0,
          wins: 0,
          bestTime: null,
          totalTime: 0,
          finishedCount: 0
        });
      }
      const stat = byRacer.get(key);
      stat.races += 1;
      const place = Number(row.Place);
      if (place === 1) stat.wins += 1;

      const t = row.TimeSeconds !== '' && row.TimeSeconds !== null && row.TimeSeconds !== undefined
        ? Number(row.TimeSeconds)
        : NaN;
      if (!Number.isNaN(t) && t > 0) {
        stat.finishedCount += 1;
        stat.totalTime += t;
        if (stat.bestTime === null || t < stat.bestTime) {
          stat.bestTime = t;
        }
      }
    }

    const standings = Array.from(byRacer.values()).map((s) => ({
      ...s,
      avgTime: s.finishedCount > 0 ? s.totalTime / s.finishedCount : null
    }));

    // Rank by fastest best time, then most wins, then name
    standings.sort((a, b) => {
      if (a.bestTime !== null && b.bestTime !== null) return a.bestTime - b.bestTime;
      if (a.bestTime !== null) return -1;
      if (b.bestTime !== null) return 1;
      return b.wins - a.wins || a.name.localeCompare(b.name);
    });
    return standings;
  }

  class StorageClient {
    constructor() {
      this.serverAvailable = false;
      this.settings = { ...DEFAULT_SETTINGS };
      this.currentFileInfo = null;
      this.historyFileInfo = null;
    }

    async init() {
      try {
        const res = await fetch('/api/health', { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          this.serverAvailable = Boolean(data && data.ok);
        }
      } catch (_) {
        this.serverAvailable = false;
      }
      return this.serverAvailable;
    }

    async loadSettings() {
      if (this.serverAvailable) {
        const res = await fetch('/api/settings', { cache: 'no-store' });
        if (!res.ok) throw new Error('Failed to load settings from local server.');
        const data = await res.json();
        this.settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
        this.currentFileInfo = data.currentFileInfo || null;
        this.historyFileInfo = data.historyFileInfo || null;
        return {
          settings: this.settings,
          currentFileInfo: this.currentFileInfo,
          historyFileInfo: this.historyFileInfo
        };
      }

      // Offline browser fallback
      try {
        const raw = localStorage.getItem(LOCAL_SETTINGS_KEY);
        if (raw) {
          this.settings = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
        }
      } catch (_) {}
      return {
        settings: this.settings,
        currentFileInfo: { path: this.settings.currentRaceFile, exists: true, rowCount: 0, raceCount: 0 },
        historyFileInfo: { path: this.settings.historicalResultsFile, exists: true, rowCount: 0, raceCount: 0 }
      };
    }

    async saveSettings(partialSettings) {
      const merged = { ...this.settings, ...partialSettings };
      if (this.serverAvailable) {
        const res = await fetch('/api/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(merged)
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          throw new Error(data.error || 'Could not save settings.');
        }
        this.settings = { ...DEFAULT_SETTINGS, ...(data.settings || merged) };
        this.currentFileInfo = data.currentFileInfo || null;
        this.historyFileInfo = data.historyFileInfo || null;
        return {
          settings: this.settings,
          currentFileInfo: this.currentFileInfo,
          historyFileInfo: this.historyFileInfo
        };
      }

      this.settings = merged;
      localStorage.setItem(LOCAL_SETTINGS_KEY, JSON.stringify(merged));
      return {
        settings: this.settings,
        currentFileInfo: { path: this.settings.currentRaceFile, exists: true, rowCount: 0, raceCount: 0 },
        historyFileInfo: { path: this.settings.historicalResultsFile, exists: true, rowCount: 0, raceCount: 0 }
      };
    }

    async browseCsvFile(options = {}) {
      if (!this.serverAvailable) {
        throw new Error('File picker requires running ScoutRacer via Start-ScoutRacer.bat.');
      }
      const res = await fetch('/api/browse-file', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: options.mode || 'save',
          initialPath: options.initialPath || '',
          title: options.title || 'Select CSV File'
        })
      });
      if (!res.ok) throw new Error('Could not open Windows file browser.');
      return res.json();
    }

    async openFolder(filePath) {
      if (!this.serverAvailable) return;
      await fetch('/api/open-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: filePath })
      });
    }

    async loadResults() {
      if (this.serverAvailable) {
        const res = await fetch('/api/results', { cache: 'no-store' });
        if (!res.ok) throw new Error('Could not read current race CSV file.');
        const data = await res.json();
        this.currentFileInfo = data.fileInfo || null;
        return {
          filePath: data.filePath,
          rows: normalizeRows(data.rows),
          fileInfo: data.fileInfo
        };
      }

      let rows = [];
      try {
        rows = JSON.parse(localStorage.getItem(LOCAL_RESULTS_KEY) || '[]');
      } catch (_) {}
      return {
        filePath: this.settings.currentRaceFile,
        rows: normalizeRows(rows),
        fileInfo: { path: this.settings.currentRaceFile, exists: true, rowCount: rows.length }
      };
    }

    async appendRaceResults(newRows) {
      if (this.serverAvailable) {
        const res = await fetch('/api/results', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rows: newRows })
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          throw new Error(data.error || 'Failed to save race results to CSV.');
        }
        this.currentFileInfo = data.fileInfo || null;
        return {
          filePath: data.filePath,
          rows: normalizeRows(data.rows),
          fileInfo: data.fileInfo
        };
      }

      const existing = (await this.loadResults()).rows;
      const updated = [...existing, ...newRows];
      localStorage.setItem(LOCAL_RESULTS_KEY, JSON.stringify(updated));
      return {
        filePath: this.settings.currentRaceFile,
        rows: updated,
        fileInfo: { path: this.settings.currentRaceFile, exists: true, rowCount: updated.length }
      };
    }

    async deleteRace(raceId) {
      if (this.serverAvailable) {
        const res = await fetch(`/api/results/${encodeURIComponent(raceId)}`, {
          method: 'DELETE'
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          throw new Error(data.error || 'Could not remove race from CSV.');
        }
        this.currentFileInfo = data.fileInfo || null;
        return {
          rows: normalizeRows(data.rows),
          fileInfo: data.fileInfo
        };
      }

      const existing = (await this.loadResults()).rows;
      const remaining = existing.filter((r) => r.RaceId !== raceId);
      localStorage.setItem(LOCAL_RESULTS_KEY, JSON.stringify(remaining));
      return { rows: remaining };
    }

    downloadCsvCopy(rows, filename = 'scout_race_results.csv') {
      if (this.serverAvailable) {
        window.location.href = '/api/results/export';
        return;
      }
      const csv = rowsToCsvString(rows);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }
  }

  global.ScoutRacerStorage = {
    StorageClient,
    CSV_HEADERS,
    DEFAULT_SETTINGS,
    groupRowsIntoHeats,
    buildStandings,
    rowsToCsvString
  };
})(window);
