# Moji Companion

UI-only Stash plugin that brings Moji performer subscription status, quick subscription actions, check triggers, and contextual navigation into Stash. See the [Moji project](https://github.com/leothevan2444/moji) for server setup.

## Scope

- **Global navigation**: Utility menu in Stash's navigation bar linking to Moji Home, Tasks, Performers, Upcoming releases, Release reviews, and plugin settings.
- **Performer cards**: Coalesced batch queries (`performerSubscriptionStates`, max 100 IDs per batch) showing subscription state, quick subscribe/unsubscribe toggles with post-mutation state reconciliation, pending review counts, and deep links to Moji. Unmatched performers (`exists: false`) do not offer subscription actions, and read failures preserve an unavailable state rather than faking unsubscribed.
- **Performer details**: Two-stage panel on performer pages showing saved subscription/activity state immediately, on-demand loading for heavier source and task statistics (`stashPerformerDetail`) with explicit incomplete/stale warnings, and asynchronous manual checks (`startSubscriptionCheck`) with controlled polling (`subscriptionCheck`).
- **Bilingual UI**: Follows the Stash interface locale for English and Chinese, including backend GraphQL error-code translation.

## Configuration and Cross-Origin Setup

1. Open **Settings → Plugins** in Stash and expand **Moji Companion**.
2. Set **Moji URL** to the address your browser uses to open Moji (for example `http://192.168.1.10:8080` or `https://moji.example.com`).
3. If Moji login is enabled, set **API key** (sent via the `ApiKey` header, never in URL query strings).
4. If Stash and Moji use different addresses, add the Stash origin shown in **Cross-origin access** to Moji **Settings → System → Access & Auth**.
5. If Stash is served over HTTPS, Moji must also be served over HTTPS (browsers block HTTPS-to-HTTP mixed content).
6. Use **Test connection** to verify reachability, CORS, authentication, and Moji version compatibility. Stash displays the result in a native notification.

`moji-companion.yml` declares `ui.csp.connect-src` (`http:`, `https:`) so Stash allows direct browser requests to the configured Moji URL.

## Compatibility and Current Boundaries

- **Stash targets**: Tested against Stash `v0.32.0` with synthetic Stash/Moji responses (`v0.31.1` browser matrix and live Moji integration pending).
- **Moji version**: Requires Moji with `performerSubscriptionStates`, `stashPerformerProfile`, `stashPerformerDetail`, `startSubscriptionCheck`, `subscriptionCheck`, and `subscriptionCheckActivity` (post-`b382753` Companion API).
- **Deferred (P1/P2)**: Batch performer-list actions, lightweight task center, GraphQL WebSocket subscriptions, Stash/Moji instance binding verification, and Scene-to-Task integration are not included in this initial P0 release.
