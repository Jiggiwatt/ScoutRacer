/**
 * ScoutRacer Start Gate Release Framework
 * Supports BOTH:
 *   1. Manual Gate Release (volunteer pulls the physical latch; timer senses gate switch opening)
 *   2. Electronic / Remote Gate Release (computer triggers a solenoid via bounded DTR/RTS pulse
 *      or an ASCII command on either the timer port or a dedicated Gate Controller COM port)
 *
 * HARDWARE SAFETY: Solenoid pulses (DTR / RTS) are strictly bounded (50ms - 1000ms) and always
 * reset back to LOW inside a finally block so a solenoid can never remain energized and overheat.
 */

(function (global) {
  'use strict';

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  class GateController {
    constructor(timerDriver, callbacks = {}) {
      this.timer = timerDriver;
      this.onLog = callbacks.onLog || (() => {});
      this.onCountdown = callbacks.onCountdown || (() => {});
      this.onGatePortChange = callbacks.onGatePortChange || (() => {});

      this.dedicatedGatePort = null;
      this.isPulsing = false;
      this.countdownAborted = false;
    }

    get hasDedicatedGatePort() {
      return Boolean(this.dedicatedGatePort);
    }

    async connectDedicatedGatePort(baudRate = 9600) {
      if (!('serial' in navigator)) {
        throw new Error('Web Serial API is not supported in this browser.');
      }
      if (this.dedicatedGatePort) {
        await this.disconnectDedicatedGatePort();
      }
      const port = await navigator.serial.requestPort();
      await port.open({
        baudRate: Number(baudRate) || 9600,
        dataBits: 8,
        stopBits: 1,
        parity: 'none'
      });
      this.dedicatedGatePort = port;
      this.onLog('sys', 'Dedicated electronic gate COM port connected.');
      this.onGatePortChange(true);
    }

    async disconnectDedicatedGatePort() {
      if (!this.dedicatedGatePort) return;
      try {
        await this.dedicatedGatePort.close();
      } catch (_) {}
      this.dedicatedGatePort = null;
      this.onLog('sys', 'Dedicated electronic gate COM port disconnected.');
      this.onGatePortChange(false);
    }

    abortCountdown() {
      this.countdownAborted = true;
      this.onCountdown(null);
    }

    /**
     * Trigger electronic gate release using the configured method.
     * Works seamlessly in Simulator Mode too!
     */
    async triggerElectronicRelease(settings, options = {}) {
      if (this.isPulsing) {
        throw new Error('Gate release pulse is already in progress.');
      }

      const useCountdown = options.skipCountdown ? false : Boolean(settings.electronicCountdown);
      this.countdownAborted = false;

      if (useCountdown) {
        for (const step of [3, 2, 1]) {
          if (this.countdownAborted) {
            this.onCountdown(null);
            return false;
          }
          this.onCountdown(step);
          await delay(850);
        }
        if (this.countdownAborted) {
          this.onCountdown(null);
          return false;
        }
        this.onCountdown('GO!');
        setTimeout(() => this.onCountdown(null), 700);
      }

      // In Simulator Mode, trigger simulated gate drop immediately
      if (this.timer.isSimulated) {
        const triggerType = settings.electronicTriggerType || 'dtr';
        const pulseMs = Math.min(1000, Math.max(50, Number(settings.electronicPulseMs) || 300));
        this.onLog('sys', `[Simulated Electronic Gate] Firing ${triggerType.toUpperCase()} trigger (${pulseMs} ms).`);
        this.timer.simulateGateRelease();
        return true;
      }

      const targetPort = this.dedicatedGatePort || this.timer.port;
      if (!targetPort) {
        throw new Error('No COM port connected for electronic gate release. Connect the timer or a dedicated gate port first.');
      }

      const triggerType = settings.electronicTriggerType || 'dtr';
      const pulseMs = Math.min(1000, Math.max(50, Number(settings.electronicPulseMs) || 300));

      this.isPulsing = true;
      try {
        if (triggerType === 'dtr' || triggerType === 'rts') {
          const signalKey = triggerType === 'dtr' ? 'dataTerminalReady' : 'requestToSend';
          this.onLog('sys', `Firing electronic gate solenoid via ${triggerType.toUpperCase()} pulse (${pulseMs} ms)...`);
          try {
            await targetPort.setSignals({ [signalKey]: true });
            await delay(pulseMs);
          } finally {
            // Guaranteed safety shutoff so solenoid can never stay energized
            await targetPort.setSignals({ [signalKey]: false });
          }
          this.onLog('sys', `${triggerType.toUpperCase()} solenoid pulse completed and returned to LOW.`);
          return true;
        }

        if (triggerType === 'ascii') {
          const cmd = (settings.electronicCommand || 'S').trim();
          if (!cmd) {
            throw new Error('Electronic release ASCII command is empty. Configure it in Settings.');
          }
          if (this.dedicatedGatePort) {
            const encoder = new TextEncoder();
            const writer = this.dedicatedGatePort.writable.getWriter();
            try {
              this.onLog('tx', `[Gate Port] ${cmd}`);
              await writer.write(encoder.encode(cmd + '\r'));
            } finally {
              writer.releaseLock();
            }
          } else {
            await this.timer.sendCommand(cmd);
          }
          return true;
        }

        throw new Error(`Unsupported electronic trigger type: ${triggerType}`);
      } finally {
        this.isPulsing = false;
      }
    }
  }

  global.ScoutRacerGate = {
    GateController
  };
})(window);
