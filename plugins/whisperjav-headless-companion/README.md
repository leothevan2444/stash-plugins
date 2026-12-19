# WhisperJAV Headless Companion

Generate or translate subtitles for one scene from the **Subtitles** tab on a Stash scene. Stash plays the resulting sidecars with its native player. The plugin works independently of the other plugins in this source.

## Setup

1. Install the plugin and refresh Stash. The package includes a Linux amd64/arm64 backend. Use Stash v0.31.1 or v0.32.0 with FFmpeg and FFprobe available to Stash.
2. Open **Settings → Plugins → WhisperJAV Headless Companion → Settings**. Set the Headless base URL without `/api/v1`. It must be reachable **from Stash**. For containers on a common network, use the Headless service name and internal port. Loopback in a Stash container refers to that container.
3. Enter the optional Headless API key and choose **Test connection**. The notification shows the file size limit for each upload and the number of translation providers advertised by Headless. It does not test those providers. Confirm address and key edits in their dialogs. Default selections save immediately. Changing the service address clears the old key. Select defaults from the capabilities offered by the service. Empty optional fields use Headless defaults.
4. Give Stash write access to the intended video directory for automatic saving. The plugin creates and removes an empty temporary file beside the video before submitting a task. If creation fails, submission stops before audio extraction or upload. Keep the Stash configuration directory persistent and allow temporary space for one extracted audio file. Set up the timer below for unattended recovery.

Use a trusted Headless endpoint and a private network or HTTPS. Stash sends audio or subtitle text to Headless. Translation can send subtitle text to its configured provider. Headless manages model availability, remote file retention and provider credentials.

## Scene workflow

Open the **Subtitles** tab on the scene page. Select a media file and choose **Generate subtitles**. **Translate subtitles** is checked each time the dialog opens. Uncheck it to transcribe only. Choose **Translate** on an existing sidecar to skip transcription. Review the input, language, format and optional models before submitting. Generation extracts the chosen audio stream as mono 16 kHz FLAC without media metadata. Translation uploads only the selected UTF-8 SRT or VTT. The service upload limit applies to the extracted input. Local subtitles are limited to 16 MiB each.

The plugin recognizes adjacent `film.srt` and `film.ja.srt` style files, also in VTT. Select the source language for an unlabeled file. Outputs use the video basename and Headless language code. Embedded tracks and symbolic links are unsupported. Resolve ambiguous same-basename videos before writing.

The tab identifies WhisperJAV transcriptions and translations using the media file ID, language, format and SHA-256 of the sidecar. The source index survives clearing task history. Existing delivery records seed this index on first use. Unmatched files appear as external subtitles, including files edited outside the plugin.

**Ready** in task results means Stash indexed the subtitle and its native caption endpoint returned timed WebVTT. **Tasks** separates execution progress from each subtitle's save status. The original can succeed even when translation fails. Incomplete artifacts are skipped. Use **Retry translation** when offered by Headless. **Sync again** uses the cached result when available. Complete subtitles are automatically saved beside the selected video. A failed save can be retried without a new transcription.

- Existing identical files are reused. A different subtitle in the same language stops automatic replacement. An exact filename conflict supports confirmed **Replace**. Resolve other naming or format conflicts manually.
- The filesystem must support hard links for new files. Replacement and deletion back up the existing bytes first. Stash rescans the affected path. Only primary-file subtitles can be verified through the native caption endpoint. Reopen the scene to refresh an already loaded player.
- Cancellation is cooperative. Completed writes remain. Clearing completed local history removes its cached copies while preserving library files, backups and remote history.

## Unattended recovery

Stash launches the plugin on demand. The scene and task views check active work. **Settings → Tasks → Synchronize subtitles** requests one recovery pass. For continuous recovery after closing the browser or restarting Stash, run one timer per instance.

The same packaged executable supports `wake` (every 30 seconds, with backoff up to five minutes) and `once` (one invocation for an external scheduler). Set `STASH_URL` and, when authentication is enabled, `STASH_API_KEY` in its environment. The timer calls only Stash GraphQL. It needs neither the library nor a Headless key. Check **Background sync** in settings. **Active** means Stash received a scheduled request in the last 90 seconds. **Check overdue** means the last request is older. **Not detected** means no scheduled request has been recorded. The status refreshes every 30 seconds while visible. Check individual tasks for actual save results.

For the repository's local amd64 development instance, run from the repository root:

```sh
make dev
docker compose -f dev/whisperjav-wake.yml up -d
docker compose -f dev/whisperjav-wake.yml logs --tail=20
```

For another installation, download the [Compose example](https://github.com/leothevan2444/stash-plugins/blob/main/dev/whisperjav-wake.yml), set `STASH_NETWORK` to the existing Docker network, and set `COMPANION_BINARY` to the absolute host path of the executable from the ZIP under `bin/linux-amd64/` or `bin/linux-arm64/`. Ensure it is executable. Recreate the timer after replacing the executable. Stop it with `docker compose -f dev/whisperjav-wake.yml down` before stopping the local stack.

## Persistence and limits

The plugin stores settings (including the API key), job history, temporary uploads, cached artifacts and backups under `plugin-data/whisperjav-headless-companion/` in the actual Stash configuration directory. Protect this directory like the Stash configuration. Backups use the SHA-256 of the original bytes and file extension. They are retained until manually removed. A changed server or media identity blocks unsafe recovery. Restore the original server address before retrying its tasks.

A native worker handles extraction and upload, or a short synchronization pass. Stash's queue is released between checks while Headless runs recognition and translation. One active task is allowed per media file. Batch actions, library-wide backfill and automatic submission on ingestion are outside this release.
