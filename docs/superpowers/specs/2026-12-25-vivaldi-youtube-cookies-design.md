# Import Vivaldi cookies for signed-in YouTube downloads

## Goal

The right-click action that copies the playing YouTube video into the current note goes through `downloadLecture` and `yt-dlp`. YouTube answers some of those requests with "Sign in to confirm you're not a bot," and `runYtDlp` currently turns that into "Shakthi stayed signed out."

The feature makes that download run as the Google user already signed in to Vivaldi. Two pieces have to match, or YouTube treats the client as a different browser:

- The Shakti webview partition sends a Vivaldi user agent.
- `yt-dlp` receives that same user agent and the YouTube and Google auth cookies.

Playback in the webview being signed in is a consequence of the same cookies. It is not a separate feature.

A cookie file does not make a private or members-only video downloadable if that Vivaldi account cannot watch it. If `yt-dlp` still reports a sign-in challenge after a real cookie file was passed, the notice says to import again and retry. It does not claim the account lacks access.

## What is already true

- The webview uses `persist:shakthi-learning`.
- `configureReader` in `src/lib/reader-check.js` already replaces the Electron user agent with generic Chrome, using Obsidian's Chromium version and a fixed macOS 10.15.7 token. Vivaldi on this Mac is 8.3.4191.64 on Chromium 156.0.8078.161 (`Last Version`). Those strings are not the same client.
- `embedVideo` in `src/lib/video-import.js` calls `downloadLecture` when the guest URL is a YouTube watch page. That is the right-click path.
- `fetchPlaylist` in `src/lib/course.js` is the other `runYtDlp` caller. It gets the same cookie file and user agent. A signed-out playlist read fails the same way.
- `syncStoreAuthSessions` only restores an O'Reilly allowlist. Google cookies must stay out of `data.json`.

## Platform

macOS only. Elsewhere, import reports "Vivaldi cookie import is available on macOS." and the download stays on today's signed-out `yt-dlp` behavior.

## User agent

One function builds the Vivaldi user agent:

`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/<Last Version> Safari/537.36 Vivaldi/<CFBundleShortVersionString>`

`Last Version` is `~/Library/Application Support/Vivaldi/Last Version`. The Vivaldi product version is `CFBundleShortVersionString` from `/Applications/Vivaldi.app/Contents/Info.plist`. If either value is missing or does not match `digits.digits.digits.digits`, return null and keep the current generic Chrome user agent.

When the function returns a string, use it in all three places:

- `session.fromPartition('persist:shakthi-learning').setUserAgent(...)` when the webview manager starts.
- The `useragent` attribute in `configureReader`, instead of the generic Chrome string.
- `yt-dlp --user-agent`.

This changes Coursera, O'Reilly, and Manning requests in that partition too. That is accepted. Do not spoof any other partition.

## Reading Vivaldi

Profile list comes from `~/Library/Application Support/Vivaldi/Local State`, key `profile.info_cache`. Each entry's object key is the profile directory. `name` is the label. If `Local State` is missing and `Default/Cookies` exists, the only profile is "Default".

Copy `<profile>/Cookies`, and `Cookies-wal` and `Cookies-shm` when they exist, into a fresh temp directory. Query the copy with `/usr/bin/sqlite3` in JSON mode. Delete the temp directory in a `finally` block.

Require columns `host_key`, `name`, `encrypted_value`, `path`, `expires_utc`, `is_secure`, `is_httponly`, and `samesite`. Also read `value` and, when present, `has_expires` and `top_frame_site_key`. Select `hex(encrypted_value)`. Empty hex means there is no encrypted value.

Do not log the keychain password, SQL rows, or cookie values.

### Decryption

`security find-generic-password -w -s "Vivaldi Safe Storage" -a "Vivaldi"`

The password stays in memory only for the import. If the command fails, write nothing and report that Vivaldi Safe Storage was not available.

`v10` is AES-128-CBC. PBKDF2-HMAC-SHA1, password equal to the keychain secret, salt `saltysalt`, 1003 iterations, 16-byte key. The IV is sixteen ASCII spaces. Strip the `v10` prefix, then decrypt. A non-empty `value` column is plaintext. Any other prefix is skipped. One row failing decrypt is a skip, not an abort.

### Time and flags

`expires_utc` is microseconds since 1601-01-01. Unix seconds are `expires_utc / 1_000_000 - 11_644_473_600`. `has_expires` of 0 or `expires_utc` of 0 means a session cookie: omit `expirationDate`. Skip cookies that are already expired.

SameSite: `-1` unspecified, `0` no restriction, `1` lax, `2` strict. Anything else is unspecified.

Skip a row when `top_frame_site_key` is present and not empty.

## Selection

The command `import-vivaldi-cookies`, "Import Vivaldi cookies", opens one dialog. YouTube login and extra domains are independent.

YouTube login is checked by default. A row qualifies when both are true:

- Remove one leading dot from `host_key`. The host equals `youtube.com` or `google.com`, or ends with `.youtube.com` or `.google.com`. `notgoogle.com` does not match.
- The name is one of `SID`, `HSID`, `SSID`, `APISID`, `SAPISID`, `SIDCC`, `__Secure-1PSID`, `__Secure-3PSID`, `__Secure-1PAPISID`, `__Secure-3PAPISID`, `__Secure-1PSIDTS`, `__Secure-3PSIDTS`, `__Secure-1PSIDCC`, `__Secure-3PSIDCC`, `__Host-1PLSID`, `__Host-3PLSID`, `__Host-GAPS`, `LOGIN_INFO`, `SOCS`, `CONSENT`.

Account cookies live on `.google.com`. YouTube-only cookies leave both the player and `yt-dlp` signed out. The allowlist is what keeps the YouTube checkbox from importing every Google cookie.

Extra domains are the distinct hosts in the chosen profile, shown without a leading dot, filtered as the user types. The user can also submit a hostname: labels of letters, digits, and hyphens, separated by dots. Selecting `example.com` imports every non-skipped cookie for that host and its subdomains.

If YouTube is checked and `google.com` is also selected, Google cookies outside the allowlist are imported too. The dialog says that an extra domain copies every cookie for that host. The YouTube checkbox still imports only the allowlist.

No YouTube checkbox and no domain: do nothing and say so.

One profile is shown by name and used as-is. More than one profile requires a choice before Import is enabled.

## Writing into the webview

Write only to `persist:shakthi-learning`. Do not write the vault partition, do not call `syncStoreAuthSessions`, and do not mutate `store.data`.

Use the field rules of `normalizeCookieForSet`, with one exception: a `__Host-` name omits `domain`, uses path `/`, and is secure. A `__Secure-` name is secure. A rejected `cookies.set` is counted. The batch continues.

If at least one cookie was set, reload every open Shakti webview on `youtube.com`, `youtu.be`, or a subdomain of either. The notice reports set and skipped counts only, never names or values. If every imported YouTube-allowlist cookie was a session cookie, say the login lasts until Obsidian quits.

## yt-dlp

`downloadLecture` and `fetchPlaylist` look in the Shakti session for the YouTube allowlist above, and only that allowlist, even if the user also imported other domains.

If `SAPISID`, `__Secure-1PSID`, `__Secure-3PSID`, or `LOGIN_INFO` is present and unexpired, write those allowlist cookies to a Netscape file in `os.tmpdir()` with mode `0600`. HttpOnly rows use the `#HttpOnly_` domain prefix. Pass `--cookies <file>` and, when the Vivaldi user agent exists, `--user-agent <that string>`. Keep `--ignore-config`. Unlink the file in a `finally` block, including timeouts and non-zero exits. Never place it in the vault, the plugin directory, or a notice.

If those markers are missing, run the existing signed-out command. A public video keeps working before any import.

If stderr matches `sign in to confirm` or `sign in to prove`, throw "YouTube asked for sign-in. Run Import Vivaldi cookies, then retry." Delete the old "Shakthi stayed signed out" wording. Use that same sentence when a cookie file was passed and YouTube still challenges. Do not try to tell those two failures apart in the notice.

## Logged-out prompt

The YouTube branch of `requestLogin` opens this dialog with YouTube checked. That branch is the Login item in the webview menu. It no longer shows "YouTube playback stays signed out in Shakthi."

When a Shakti webview finishes loading `youtube.com`, `youtu.be`, or a subdomain, and the partition lacks an unexpired `SAPISID`, `__Secure-1PSID`, `__Secure-3PSID`, or `LOGIN_INFO`, show one toolbar row. It says the embedded YouTube page is signed out. One button opens the dialog. One button dismisses the row for the rest of the Obsidian process. `youtube-nocookie.com` does not trigger it. A successful import hides it.

The right-click download does not depend on that row. It checks the session itself.

## Modules

- `src/lib/vivaldi-cookies.js` finds profiles, builds the user agent, copies the database, decrypts, and selects cookies. Tests inject the filesystem, sqlite runner, and keychain reader.
- `src/lib/vivaldi-import.js` calls `session.cookies.set`, writes the Netscape file, reloads YouTube webviews, and owns the dialog and toolbar row.
- `configureReader` and `WebviewManager` call the user-agent helper.
- `runYtDlp` gains an optional cookie file and user agent from `vivaldi-import.js`. `downloadLecture` and `fetchPlaylist` pass them. Tests that call `runYtDlp` directly stay signed out unless they pass a file.

## Dialog

The centered dialog won. The toolbar sheet and the reader drawer are discarded. Delete `src/lib/vivaldi-import.prototype.html` when the real modal lands. Do not ship the prototype switcher.

Use an Obsidian `Modal` titled "Import Vivaldi cookies". The header shows the Vivaldi profile name on the right. The body is one column:

- A checkbox, "YouTube login", checked by default. Its description says it copies the Google and YouTube sign-in cookies used to play and download the lecture.
- A search field, "Search or add a domain".
- A scrollable checkbox list of hosts. The list scrolls inside the modal when the window is short. Checking a host shows one line: an added domain copies every cookie for that host, while YouTube login stays on the sign-in cookies only.
- Footer buttons Cancel and Import. Both have a visible 1px border. Import is the accent button.

No emoji. Cookie values are never rendered. Space Grotesk is not required on this title. Use the same interface font and tokens as the note-font modal.

## Errors

Missing Vivaldi directory, unreadable database, sqlite failure, and keychain failure stop the import before `cookies.set`. One sentence, no secret.

Per-row skips: unknown prefix, decrypt failure, expired cookie, partitioned cookie, empty name or value, rejected `cookies.set`.

## Tests

`test/vivaldi-cookies.test.js` and the existing YouTube download tests:

- A `v10` blob encrypted in the test decrypts to the plaintext. A `v20` prefix is skipped.
- An expired Chromium timestamp is skipped. Zero expiry becomes a session cookie. A future timestamp converts to the expected Unix seconds.
- The YouTube choice keeps an allowlisted `.google.com` cookie and drops any other `.google.com` cookie.
- Selected `example.com` keeps `www.example.com` and drops `notexample.com`.
- `__Host-` output has no domain, path `/`, and secure true.
- A non-empty `top_frame_site_key` is skipped.
- The user agent uses `Last Version` and `CFBundleShortVersionString`. A missing or malformed version returns null.
- The importer writes only `persist:shakthi-learning` and does not save the store.
- The Netscape writer emits the allowlist only, uses `#HttpOnly_` when needed, and the download deletes the temp file when `yt-dlp` fails.
- Missing marker cookies still invoke `yt-dlp` with no `--cookies` argument.
- The logged-out helper is true only when those markers are missing, and a dismissed flag hides the row.

No test reads `~/Library/Application Support/Vivaldi` or the real keychain.

## Out of scope

- Importing the whole Vivaldi profile as the default.
- Writing cookies into `data.json`, Obsidian Sync, or the vault partition.
- Putting extra-domain cookies on the `yt-dlp` command line.
- Chrome, Edge, or Firefox.
- Windows or Linux cookie stores.
- A background import on classroom open.
