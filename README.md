# ScoutRacer — Scout Buggy Racing Timer

A simple, offline-ready Windows application for running 1-to-4-track Scout buggy races with a **BestTrack "The Champ"** finish line timer, inspired by the open-source [DerbyNet](https://github.com/jeffpiazza/derbynet) serial protocol.

No extra software or installers are required — it runs using Windows 10's built-in PowerShell and Microsoft Edge (or Google Chrome).

---

## Quick Start

1. **Double-click `Start-ScoutRacer.bat`** inside the `ScoutRacer` folder.
   - A small black status window will open (leave it open while racing; press **Ctrl+C** or **Q** in that window to stop).
   - Microsoft Edge or Google Chrome will automatically open ScoutRacer.
2. **Open the Audience Scoreboard (optional, for a TV or projector):**
   - Click **📺 Scoreboard** in the top-right bar to open a dedicated full-screen display window.
   - Drag that window onto your external display and click **Fullscreen** — it updates live as you line up racers, count down, race, and post podium results & standings!
3. **Try it right away (no track required):**
   - Click **Try Simulator Mode** to practice running races, viewing podium results, and saving CSV files without plugging in the timer.
4. **Connect your BestTrack "The Champ" timer:**
   - Plug your USB-to-Serial adapter into the Windows 10 PC.
   - Click **Connect Timer** in ScoutRacer and choose your COM port from the popup list.

---

## Running a Race (3 Simple Steps)

1. **Step 1 — Line Up Racers (Tracks 1 to 4):**
   - Type the racer's name into each occupied track (1 to 4). Leave empty tracks blank.
   - Use **Rotate Tracks** between heats if you want the same Scouts to try different lanes.
2. **Step 2 — Start Race:**
   - Click **Arm Timer & Start Race**. ScoutRacer resets The Champ, masks any unused tracks, and waits for the start gate.
   - **Manual Gate Mode:** Release the physical start gate latch by hand.
   - **Electronic Gate Mode:** Click **Release Start Gate** to fire the timed solenoid pulse (with an optional 3–2–1–GO countdown).
   - If a buggy stalls on the track, click **Force Finish (DNF)** to record the buggies that crossed the finish line.
3. **Step 3 — Results & Automatic Saving:**
   - As soon as the buggies finish, positions (**1st, 2nd, 3rd, 4th**), racer names, tracks, and exact times appear on screen.
   - Every finished heat is **automatically saved** to your configured **Current Race File (.csv)**, which opens directly in Excel.

---

## Settings & CSV Files

Open the **Settings** tab to configure:

* **Current Race File (`.csv`):** Click **Browse…** to pick an existing CSV file or create a new one for a new race day. Switching files loads that file's races immediately.
* **Historical Results File (`.csv`):** Click **Browse…** to choose the historical results file (saved in `config/settings.json` and ready for future multi-event history and all-time track record features).
* **Start Gate Release Mode:** Switch between **Manual Gate Release** and **Electronic / Remote Gate Release** (supports bounded DTR/RTS solenoid pulses or a custom ASCII command, either on the timer's COM port or a separate Gate COM port).
  * *Hardware Safety:* Electronic solenoid pulses are capped at 1000 ms and automatically return to LOW immediately after firing so a solenoid cannot stay energized.
* **BestTrack "The Champ" Settings:** Baud rate (`9600` default), decimal precision (3, 4, or 5 places), automatic empty-lane masking (`om1`–`om4`), and start-gate switch monitoring (`rs`).

---

## First-Time Track Test Checklist

Before race day, do a quick 5-minute check with the physical BestTrack timer:

1. Launch `Start-ScoutRacer.bat` and click **Connect Timer** → pick your USB-to-Serial COM port.
2. Go to **Settings → Timer Diagnostics & Serial Monitor** at the bottom of the page.
3. Click **Query Version (`v`)** — you should see a response line appear in green (`RX ←`).
4. Click **Check Gate Switch (`rs`)** with the start gate closed, then again with the start gate open (you should see `1` and `0`).
5. Go back to **Race Control**, enter 2 test names on Tracks 1 and 2, click **Arm Timer & Start Race**, drop the gate, and wave a hand/car across Sensors 1 and 2 to verify times appear and save to your CSV file.

---

## Updating ScoutRacer on Any Race PC

* **Double-click `Update-ScoutRacer.bat`** while connected to the internet.
  - Automatically downloads the latest version from GitHub (**no Git install or GitHub login required** when the repo is Public; uses `git pull` automatically if the folder is a Git clone).
  - Never overwrites your saved race CSV files (`data\`) or local settings (`config\`).
  - If ScoutRacer was already open in Edge/Chrome, press **Ctrl+F5** in the browser tab after updating.

---

## Folder Layout

```text
ScoutRacer/
├── Start-ScoutRacer.bat         # Double-click this to launch ScoutRacer
├── Update-ScoutRacer.bat        # Double-click this to pull the latest version from GitHub
├── server.ps1                   # Built-in Windows local web & CSV file server
├── update.ps1                   # Zero-install PowerShell updater script
├── config/
│   └── settings.json            # Saved app settings & chosen CSV file paths
├── data/
│   ├── current_race_results.csv # Default Current Race File
│   └── historical_results.csv   # Default Historical Results File (for future use)
└── app/                         # Web interface, Scoreboard & BestTrack "The Champ" driver
```
