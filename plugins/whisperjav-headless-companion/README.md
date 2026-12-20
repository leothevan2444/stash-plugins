# WhisperJAV Headless Companion

Process selected or filtered scenes from **Scenes**, or generate and translate subtitles from a scene’s **Subtitles** tab. Stash plays the resulting sidecars with its native player. The plugin works independently of the other plugins in this source. See the [WhisperJAV Headless project](https://github.com/leothevan2444/WhisperJAV-Headless) for server setup.

## Setup

1. Install the plugin and refresh Stash. The package includes a Linux amd64/arm64 backend. Use Stash v0.31.1 or v0.32.0 with FFmpeg and FFprobe available to Stash.
2. Open **Settings → Plugins**, expand **WhisperJAV Headless Companion** and select **Settings**. Use WhisperJAV Headless v0.7.0 or a compatible service that accepts task tags. Set the Headless base URL without `/api/v1`. It must be reachable **from Stash**. For containers on a common network, use the Headless service name and internal port. Loopback in a Stash container refers to that container.
3. Enter the optional Headless API key and choose **Test connection**. The notification shows the file size limit for each upload and the number of translation providers advertised by Headless. It does not test those providers. Confirm address and key edits in their dialogs. Default selections save immediately. Changing the service address clears the old key. Select defaults from the capabilities offered by the service. Empty optional fields use Headless defaults.
4. Give Stash write access to the intended video directory for automatic saving. The plugin creates and removes an empty temporary file beside the video before submitting a task. If creation fails, submission stops before audio extraction or upload. Keep the Stash configuration directory persistent and allow temporary space for each concurrent audio extraction and any pending upload retries. Background sync is enabled by default.

Use a trusted Headless endpoint and a private network or HTTPS. Stash sends audio or subtitle text to Headless. New uploads include the fixed source tag `Stash` and use the studio code as the filename stem, falling back to `scene-<Stash scene ID>`. For example, `DEMO-123.flac` or `scene-42.vtt`. The plugin does not send the scene title, library tags or original file path in upload metadata. The local sidecar still uses the video basename. Translation can send subtitle text to its configured provider. Headless manages model availability, remote file retention and provider credentials.

## Progress and timings

While extracting audio, visible task lists show elapsed time and an estimated percentage based on the selected file's duration in Stash. The percentage stays below 100 until FFmpeg exits successfully. When duration is unavailable, only elapsed time is shown. Subtitle-only translation skips extraction.

Open a task or expand **Stage timings** next to a scene in a batch. Local wait runs from creation to the first worker pickup, including any batch pause before pickup. Extraction covers the latest FFmpeg run. Upload and subtitle sync count time spent in those operations across retries, excluding idle time between checks. Headless reports completed stages for the current attempt, including queue time, transcription and translation. Missing measurements are omitted, including on older tasks. Stages can overlap and their sum does not measure end-to-end latency.

## Batch subtitles

Choose **Complete library subtitles…** beside the task pager or in **Settings → Tasks** to preview missing originals and translations across the entire library. Nothing is submitted until confirmation.

Open **Scenes → Batch subtitles**, or select scenes to limit the action to those IDs. With no selection the dialog includes every matching page. An unfiltered list covers the whole library. Check the scope and estimated count before starting. A preview keeps its scene IDs and primary file IDs for up to one hour. Reopen the dialog to refresh the selection or subtitle index. Browsing or opening a preview never starts a media job.

| Action | When to use it | Uploaded input |
| --- | --- | --- |
| Generate subtitles | Add missing originals. Keep **Translate subtitles** checked to also produce a missing translation during recognition. Scenes with an original are skipped. | Extracted audio |
| Translate subtitles | Add missing translations where exactly one matching original exists. | Existing subtitle |
| Complete missing subtitles | Fill either gap. Translate an existing original, generate only the original when the target exists, or produce both together. | Existing subtitle or extracted audio |

Choose explicit source and target languages for reliable matching. The dialog starts with plugin settings and uses advertised translation language defaults for empty language selections. Changes apply only to this batch. The default audio stream falls back to the first audio stream. **Match source language or skip** requires a matching language tag. Batches use the primary video and keep all existing files. They never replace an existing subtitle automatically.

Estimates use the Stash index and active jobs. Rescan externally added or removed subtitles before opening a preview. SRT and VTT both count regardless of the output format. Unknown languages, ambiguous originals, missing files and active work can cause skips. Before processing a candidate the plugin checks the actual files, audio stream when needed and directory permissions. A change that would switch from an audio upload to a subtitle upload or vice versa requires a new preview.

**Start processing** opens progress details. Close them at any time and reopen the batch from the plugin’s **Tasks** tab. Each batch occupies one row. The progress counter includes skipped, failed and canceled scenes. Filter the children by status and use scene links to inspect individual files. Lists show 20 entries per page.

- **Pause** stops new admissions. Work already admitted continues through delivery. **Resume** releases the remaining queue.
- **Cancel batch** drops waiting work and requests cancellation for active jobs. Saved subtitles remain.
- **Retry failed scenes** is available after processing ends. It excludes completed and skipped scenes. Delivery retries reuse existing results. Remote retries may incur provider charges. Review unresolved conflicts in the scene task history.
- Check the service address, credentials and temporary storage if processing pauses unexpectedly. Restore the original service address before resuming. Temporary network failures back off automatically.

**Audio extraction concurrency** sets the maximum number of videos extracted together in a native task (1–5, default 1). Changes apply to the next group. Start with 1 on a single hard drive. Try 2 on SSDs or independent disks and compare the extraction times. Higher values require more CPU, disk bandwidth and temporary space. Stash shows progress for the current group, with equal weight per video. Extraction accounts for 90% of each video. If the duration is unknown, extraction progress updates when FFmpeg finishes. Upload progress uses bytes read and stops at 99% pending the response and local bookkeeping. Subtitle-only translations and upload retries skip extraction and start at 0%.

A full progress bar means the worker has finished its local attempts. Check the plugin task list for individual results, retries, remote transcription, translation and subtitle delivery.

The local queue persists in the plugin database. The next group can start as soon as the current worker finishes its uploads, even while previous videos are queued, transcribing, translating or awaiting delivery. Headless controls its own queue. A large batch can therefore use substantial storage on Headless. Pause the batch to stop new admissions. Temporary service failures delay new admissions during retry backoff. Workers yield to Stash between groups. Files upload one at a time. Subtitle-only translations skip extraction. Headless controls actual model concurrency. No extra scheduler is required.

## Scene workflow

Open the **Subtitles** tab on the scene page. Select a media file and choose **Generate subtitles**. The toolbar’s **Subtitles** shortcut opens generation directly when there is no task history. A clock or spinner indicates queued or running work and temporarily disables the shortcut. Check active work in plugin settings. When idle, the shortcut opens **Subtitle tasks** if any records exist. Choose **Regenerate** to review new parameters. A check mark means at least one recorded task succeeded. Check the file list for current availability. The settings task list shows 20 records per page. The pager stays visible, with unavailable directions disabled. **Translate subtitles** is checked each time the dialog opens. Uncheck it to transcribe only. Choose **Translate** on an existing sidecar to skip transcription. Review the input, language, format and optional models before submitting. Generation extracts the chosen audio stream as mono 16 kHz FLAC without media metadata. Translation uploads only the selected UTF-8 SRT or VTT. The service upload limit applies to the extracted input. Local subtitles are limited to 16 MiB each.

Opening the tab lists subtitle files without probing audio. Opening generation checks available audio streams and service capabilities. Reopening the dialog for the same media selection within a minute reuses a successful audio probe. Submission checks the media and service again. Translating an existing subtitle skips audio probing.

The plugin recognizes adjacent `film.srt` and `film.ja.srt` style files, also in VTT. Select the source language for an unlabeled file. Outputs use the video basename and Headless language code. Embedded tracks and symbolic links are unsupported. Resolve ambiguous same-basename videos before writing.

The tab identifies WhisperJAV transcriptions and translations using the media file ID, language, format and SHA-256 of the sidecar. The source index survives clearing task history. Existing delivery records seed this index on first use. Unmatched files appear as external subtitles, including files edited outside the plugin.

**Ready** in task results means Stash indexed the subtitle and its native caption endpoint returned timed WebVTT. **Tasks** separates execution progress from each subtitle's save status. The original can succeed even when translation fails. Incomplete artifacts are skipped. Use **Retry translation** when offered by Headless. **Sync again** uses the cached result when available. Complete subtitles are automatically saved beside the selected video. A failed save can be retried without a new transcription.

- Existing identical files are reused. A different subtitle in the same language stops automatic replacement. An exact filename conflict supports confirmed **Replace**. Resolve other naming or format conflicts manually.
- The filesystem must support hard links for new files. Replacement and deletion back up the existing bytes first. Stash rescans the affected path. Only primary-file subtitles can be verified through the native caption endpoint. Reopen the scene to refresh an already loaded player.
- Cancellation is cooperative. Completed writes remain. The task list keeps completed records and their cached results.

Settings reuse successful Headless capability checks for up to one minute in the current page. Changing the address or key clears the cache. **Test connection** always contacts Headless.

## Reading and editing

Click an SRT or VTT row in **External subtitles** to read it. A vertical bar marks the selected row. Click the selected row again to close the reader. For the primary file, the reader prefers the first Stash caption matching the browser language, then an indexed or readable track. Hover over an action icon to see its label. Choose **Compare** to the right of **Delete** on another row to display overlapping cues below the first track. The reader follows the primary video, highlights the current line and scrolls it smoothly into view unless the browser requests reduced motion. Click a timestamp to seek. The reader toolbar stays visible above the scrolling cues. Manual scrolling suspends **Follow playback** until 2.5 seconds after scrolling stops. Uncheck it to stay at your own position. The reader selection is independent of the player's caption menu.

Double-click a cue or press Enter on its text to edit that line. Opening another cue keeps previous changes in the draft. Save all changes together. Blank lines and timing arrows cannot be inserted. Subtitle timing, cue IDs, formatting outside the edited bodies and line endings are preserved. The original file is backed up before replacement. Files with out-of-order cues need correction before reading. Resolve any external changes before saving. Reopen the scene to refresh an already loaded player track.

## Card badges

Home and grid cards show a **CC** pill above the resolution and duration when Stash has indexed captions. Up to two language codes are displayed with a count for additional languages. A spinner indicates pending subtitle work. The tooltip lists languages, formats and recorded origins. Cards batch requests and use indexed metadata without opening files. The Subtitles tab verifies actual file contents.

## New scenes

**Generate subtitles for newly added scenes** is off by default. Set the Headless address and review **Subtitle defaults** before turning it on. The built-in background service groups new scenes and generates original subtitles only. It sends extracted audio from the primary video with the same upload naming and source tag as manual generation. It never requests translation or uploads an existing subtitle in this mode.

Choose a source language to skip matching sidecars. With the Headless language default, any recognized external SRT or VTT causes a skip to avoid duplicate recognition. Existing files and active work are protected. Use **Complete library subtitles…** to process older scenes or add translations.

Stopping background sync leaves newly added IDs waiting until restart. Disabling automatic generation or changing the service address discards unclaimed IDs. Submitted batches remain in **Tasks** and can be canceled there. A temporary service failure leaves pending IDs available for another attempt.

## Background sync

The built-in Linux service continues after the browser closes. It needs no inbound port, Webhook target or extra container. After installing the plugin, refresh Stash to load the UI. The service starts automatically on that first load. Opening the plugin settings or submitting a task also checks the service. **Stop** in the plugin settings persists across restarts. Choose **Start** to enable it again. Stopping background checks leaves tasks intact. Task views show the last locally recorded state while background sync is stopped.

The status in **Settings → Built-in background sync** shows the current mode.

| Mode | Behavior |
| --- | --- |
| Live sync | With Headless v0.13.0 or a compatible event stream, the service opens one outbound SSE connection for active jobs. Progress updates come from events. Transitions trigger a task detail check, with a periodic check about once a minute. |
| Periodic sync | While connecting, after a disconnect or with an older server, the service checks active jobs via REST about every five seconds. It retries the stream automatically. |
| Standby | No remote work needs updates. The service closes an idle connection after about a minute and continues checking for local work. |

The connection uses the same service address and optional API key as other Headless requests. If a reverse proxy delays events, disable buffering for `/api/v1/events` and allow read timeouts longer than the 15-second heartbeat. On reconnect the service resumes with its saved cursor and refreshes unfinished tasks, including progress samples that cannot be replayed. If a task is removed from Headless, saved local subtitles remain available.

Visible task views refresh local data about every four seconds for lists, two seconds for details and one second during extraction. Hidden tabs pause these refreshes. Headless does not send events directly to the browser.

Stash v0.31.1 and v0.32.0 provide no plugin installation or startup hook. After a restart the first UI load, return to a visible page, browser reconnection or newly created scene can restore the service. If none of these events occurs, work may wait. Expand the hook summary below **Generate subtitles for newly added scenes** in the plugin’s **Settings** tab to see the trigger. The scene creation hook checks whether the service needs to start and records the scene ID only when automatic generation is enabled. The service handles all media work. Multiple triggers share a nonblocking process lock.

The service keeps the Stash plugin session in memory and exits when the plugin is disabled, removed or replaced. Open Stash again after upgrading. If the session becomes unusable, use **Restart** in plugin settings once the service has stopped. **Settings → Tasks → Sync progress** checks unfinished work once, including when automatic sync is stopped. The heading, button and explanation follow the Stash interface language (English or Chinese).

## Persistence and limits

The plugin stores settings (including the API key), job history, temporary uploads, cached artifacts and backups under `plugin-data/whisperjav-headless-companion/` in the actual Stash configuration directory. Protect this directory like the Stash configuration. Backups use the SHA-256 of the original bytes and file extension. They are retained until manually removed. A changed server or media identity blocks unsafe recovery. Restore the original server address before retrying its tasks.

Native workers handle input preparation and upload. The built-in service handles remote updates and delivery independently of extraction on other files. Progress checks do not enqueue native tasks. Stash still lists explicit **Sync progress** actions and scans of saved subtitles. One active task is allowed per media file.
