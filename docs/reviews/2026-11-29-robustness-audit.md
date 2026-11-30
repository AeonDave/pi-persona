# Pi 1.7.0 robustness audit

This review covers the local pi-persona checkout based on `587ca4a5`, including the pending Pi 1.7.0 and flow changes. It examines failure paths as well as successful runs.

| Area | Reproduced behavior | Correction and evidence |
| --- | --- | --- |
| Worktree export | Git display settings could produce an inapplicable patch. Trimming a valid patch could remove trailing content whitespace. Git text output containing non-UTF-8 bytes could be altered during decoding. | Export uses Git's patch representation. The tests apply the patch to its base and compare file bytes. An unrepresentable text patch retains the original checkout and reports its location. |
| Worker termination | A child without a saved conversation could report that it might still be writing and have its worktree exported and removed. | Explicit uncertainty retains the checkout without export. Tests also cover a confirmed stop and engines that supply no quiescence flag on an ordinary run. |
| Worker communication | A silent broker could leave registration pending. After disconnection a peer lookup could repeatedly schedule itself. A late acknowledgement could revive a closed bridge. | Ordinary registration has a 10-second deadline after connection. Disconnection clears the roster and ends the bridge lifecycle. Coverage includes real IPC and registration/shutdown races. |
| Exocom ledger | An out-of-space error while restoring the final newline could truncate a complete claim. At shutdown, a ledger-wide write failure could cost a full lock-retry window for every claim. | The write fails without losing the valid record. A retry preserves both claims. Teardown releases the session lease after the first transaction-wide failure. A per-claim refusal still allows cleanup of subsequent claims. |
| F9 controls | After the selected worker and its row disappeared, the first directed action could stop a newly arrived job. | An empty frame preserves the lost-selection guard until a replacement row can be shown. |
| Council configuration | Inline members inherited from the persona could override the caller's explicitly selected roster or a new strategy's declared default team. | The resolver preserves explicit call members, explicit rosters and documented strategy defaults in order. Strategies without a default team still inherit the profile's group. |
| Package qualification | A host with hoisted npm dependencies could fail a source smoke. A copied host could pass the bundled CLI test despite an unusable public SDK. | Both smoke runners resolve public exports from the selected host. The tarball check copies the resolved dependency graph and imports the SDK from the candidate before exercising both engines. |

## Coverage and limits

- The installed tarball runs with each engine and a deterministic local provider. The checks cover loading packaged `code_outline` grammars, worker completion, cancellation, shutdown and network isolation.
- The live Sonnet 5.5 wake test delivered three worker results in one supervisor follow-up. The separate child-engine drive returned the requested marker.
- Local tool checks covered all 25 declared source file extensions. The image checks exercised ASCII and color rendering and first-frame selection for animated GIF and WebP.
- All 136 reviewed local Markdown links and anchors resolved. Across 253 production TypeScript files the local runtime import graph had no missing modules or cycles. The child skill entry is loaded by path and three files supply types only.
- Two sets of test assumptions surfaced under different conditions. On Node 22.19, the simulated interval continued firing after its own callback cancelled it. Native timers confirmed that the real renderer stopped. Under load, a test child could time out before emitting its first tool event or installing its signal handler. The tests now wait for the relevant event and retain the original timeout and cleanup assertions.
- Idle-triggered native compaction remains disabled on Pi 1.7.0. The standalone host reproducer observed two starts, one completion event and a missing cancellation notification during overlapping compactions. It used no provider or network requests.

## Qualification of the November 29 snapshot

| Platform | Node | Passed | Failed | Skipped |
| --- | --- | ---: | ---: | ---: |
| Windows | 26.3.0 | 3,884 | 0 | 2 |
| Ubuntu on WSL2 | 22.19.0 | 3,888 | 0 | 0 |

Both full suites started from the same 652 source, fixture, configuration and test inputs. Windows
has two documented skips. Two Unix-socket tests register only on POSIX. TypeScript strict checking
passed. The npm audit of development and runtime dependencies reported zero known vulnerabilities.

The 306-file tarball had SHA-256 `c78ee8bcd58ad4d4e6500b81b5e0d717b139e9548e10625419a4c872908a84af`.
The installed Pi 1.7.0 SDK loaded from the isolated candidate. Both engines completed 21 local
provider requests each with zero network requests during execution. Nothing was published.
