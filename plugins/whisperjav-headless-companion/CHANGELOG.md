# Changelog

## 0.7.2

- Continue processing new batches of audio without waiting for remote subtitles. Extraction concurrency only controls local FFmpeg work.

## 0.7.1

- Show aggregate extraction and upload progress for each worker in the native Stash queue.

## 0.7.0

- Subscribe to Headless v0.13.0 task events automatically, with cursor recovery, periodic reconciliation and polling fallback.
- Keep remote updates and subtitle delivery running during unrelated audio extractions.
- Show the active sync mode, remote pauses and removed tasks. Task views only refresh local progress.

## 0.6.0

- Allow one to five parallel audio extractions per native task, with one by default.
- Show live audio extraction progress and stage timings for single tasks and batch members.

## 0.5.0

- Optionally generate original subtitles for newly added scenes through built-in background sync. Disabled by default.

## 0.4.3

- Preview and complete missing subtitles across the library from either task page.

## 0.4.2

- Collapse the Companion group by default in Stash plugin settings.

## 0.4.1

- Check Headless progress and subtitle delivery directly without adding a completed Stash task for every poll. Keep native uploads, targeted scans and manual synchronization available.

## 0.4.0

- Generate, translate or complete missing subtitles for selected scenes or all filtered pages from one native toolbar action.
- Preview indexed coverage and check each primary file before processing. Protect existing subtitles and require explicit translation or completion mode to upload an existing subtitle.
- Persist batch membership, bound submissions and interleave interactive work. Show grouped progress, per-scene outcomes, pause, resume, cancellation and failed-item retries.

## 0.3.0

- Send the Stash source tag with new Headless uploads. Use WhisperJAV Headless v0.7.0 or a compatible service with task tags.
- Name uploaded audio and subtitles after the studio code or Stash scene ID. Keep local sidecar names unchanged.
- Preserve the original request metadata when retrying an interrupted upload.

## 0.2.0

- Enable built-in background sync by default, respect manual stops and recover on UI activity or scene creation. Remove the standalone scheduler.
- Read and compare subtitles alongside the player, follow playback and seek by timestamp.
- Edit cue text with backups, file identity checks and source tracking.
- Show caption languages and pending work above the specifications on home and grid cards.
- Move scene task history and regeneration to the toolbar with queue and completion badges.
- Toggle tracks in the external subtitle list and prefer the native default language.
- Resume following after manual scrolling and edit one cue at a time by double-clicking.
- Increase subtitle row height and icon size while keeping status inline. Keep playback controls inside the reader, center loading indicators and scroll smoothly.
- Show page and entry counts with previous and next buttons. Remove the history clearing button and localize the native sync task.
- Load sync status with settings and reuse recent capability checks.
- Defer audio probing until generation and reuse the probe when reopening the dialog.

## 0.1.0

- Generate and translate single-scene subtitles through WhisperJAV Headless.
- Manage sidecars with conflict protection, backups and native playback verification.
- Recover pending tasks through persisted job state and an optional Stash-only timer.
