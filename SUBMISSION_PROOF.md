# Submission Proof: VoucherQuotaSponsor (Track 1)

- **Track:** Track 1, Custom `willPay` Policy Contract
- **Network:** Pharos Atlantic Testnet, Chain ID `688689` (native gas token PHRS)
- **Sponsor contract:** `0xC8Ad8A85E5eA27F4A7b1EecCB6fD71cf1F9E81b7`
- **Deploy tx:** `0xb424dbf701bf775f7cf7c0f2e56c316c01099f9c2c075cbd503283999213984a` (block `34734126`)
- **SponsorRegistry:** `0x6971878d08a820dcd2ac83a879752788ade4f6c5`
- **ReferenceApp:** `0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983` (`run(uint256)`, selector `0xa444f5e9`)
- **Authorizer / owner / deployer:** `0x589CE3e4D91Cdfc0efe4d44130879B001E9c4F57`
- **Account A (sender):** `0x38B0bEcF230C9Aa9Cbef309d8C79e07d4bB6aA7c`
- **Account B (control):** `0xF61e5eE1b7D09ad704708CfadBEf150711C3d756`
- **Account C:** `0x94C89265D7f3dc92205c23C523104d303f5D2832`
- **Explorer:** https://atlantic.pharosscan.xyz

All transactions below are confirmed on-chain. No private keys, seed phrases or `.env` files are
included in this repository (the working copy keeps its `.env` outside the repository directory and
`.env` is gitignored).

---

## 1. Policy configuration (our sponsor)

| Step | Tx | Block | State after |
|---|---|---|---|
| Deploy (`registry`, owner, authorizer, maxGas `200000`, maxFee `10 gwei`) | `0xb424dbf7…984a` | `34734126` | `paused=false`, `voucherRequired=true`, deploy gas `1826970` |
| `setTargetSelector(ReferenceApp, 0xa444f5e9, true)` | `0x8a427207…7bf2` | `34734150` | only `run(uint256)` on ReferenceApp allowed |
| `setVaultMaxGasPrice(10 gwei)` | `0x592fbd13…d266` | `34734160` | registry cap = `10 gwei` |
| `fundAndLock(300 PHRS)` | `0x75a5ca92…5265` | `34734169` | `lockedBalanceOf(sponsor) = 300 PHRS` (water level at 10 gwei ≈ 200) |
| `grantBudget(A, 0.005 PHRS)` | `0xce715cdb…fa47` | `34734179` | A budget = `0.005 PHRS` |
| `grantBudget(B, 0.005 PHRS)` | `0x728786e6…f401` | `34734189` | B budget = `0.005 PHRS` |
| `grantBudget(C, 0.005 PHRS)` | `0x1004e847…6d80` | `34734199` | C budget = `0.005 PHRS` (C has a budget on purpose; see below) |
| `topUp(A, 9.996 PHRS)` | `0xcfe5971b…53ff` | `34740675` | A budget = `10 PHRS` |
| `topUp(B, 9.996 PHRS)` | `0xa1b806ae…3230` | `34740687` | B budget = `10 PHRS` |
| `topUp(C, 9.995 PHRS)` | `0x5950c8cd…1036` | `34740698` | C budget = `10 PHRS` |

Records: `deployments/atlantic.json`, `deployments/atlantic-config.json`,
`deployments/atlantic-topup.json`.

## 2. Live boundary evidence against our own sponsor

Three exact-calldata EIP-712 vouchers were issued by the authorizer (domain `VoucherQuotaSponsor`
v1, chain `688689`, verifying contract = sponsor):

- A, nonce 1: `run(1)`, maxGasLimit `150000`, maxFeePerGas `10 gwei`
- A, nonce 2: `run(1)`, same caps (kept unused; used by C in the spoof case)
- B, nonce 1: `run(1)`, same caps

Each voucher also commits to `callDataHash = keccak256(run(1))`; `payerData` is 213 bytes
(`r||s||v` signature appended). Every transaction used `gasLimit = 100000`, `maxFeePerGas = 10 gwei`,
`value = 0`, target `ReferenceApp.run(1)`, `payer = 0xC8Ad…81b7`. Reservation =
`100000 × 10 gwei = 0.001 PHRS`.

| Case | Tx | Block | Status | Gas used | Fee bearer | Quota / balance evidence |
|---|---|---|---|---|---|---|
| **A + valid voucher (nonce 1)** | [`0xd3241495…36e2`](https://atlantic.pharosscan.xyz/tx/0xd32414959c79813dbbcb7a93359bc9d2d622ca08fa8b68e783c76040020636e2) | `34734255` | `0x1` | `71443` (`0.000071443 PHRS`) | **Sponsor** (vault `300` to `299.999928557 PHRS`) | `Sponsored`: `reservedWei = 1000000000000000`, `remainingWei = 4000000000000000`, `voucherNonce = 1`; A budget `0.005` to `0.004 PHRS`; A balance delta `0`; `voucherUsed[A][1] = true` |
| **C + A's unused voucher (nonce 2)** | [`0xaebde52a…115e`](https://atlantic.pharosscan.xyz/tx/0xaebde52a6c84d703cd8feb0f957c465d9d86647e603716f0bb4e8031525b115e) | `34734268` | `0x0` | `38552` (`0.000038552 PHRS`) | **Sender C** (`0.01987382` to `0.019835268 PHRS`) | **C has a 0.005 PHRS budget**, so the decline is identity isolation (`voucher.sender = A != C`), not an empty budget; C budget unchanged at `0.005 PHRS`; `voucherUsed[A][2]` and `voucherUsed[C][2]` stay `false`; no `Sponsored` log; sponsor vault unchanged |
| **A + replayed voucher (nonce 1)** | [`0xbaf0d1b2…be55`](https://atlantic.pharosscan.xyz/tx/0xbaf0d1b222fe6e6fb45c009f7706e752482fe10bfcf8234d2d6e577c4bc4be55) | `34734290` | `0x0` | `41566` (`0.000041566 PHRS`) | **Sender A** (`0.019839723` to `0.019798157 PHRS`) | declined (`voucherUsed[A][1]`); no `Sponsored` log; A budget unchanged at `0.004 PHRS`; sponsor vault unchanged |
| **B control + valid voucher (nonce 1)** | [`0xb6c66bf1…d64d`](https://atlantic.pharosscan.xyz/tx/0xb6c66bf11f5c11b9c6adfbc05fa4d1d8b36dd0ac598425b1c724af29b612d64d) | `34734303` | `0x1` | `71455` (`0.000071455 PHRS`) | **Sponsor** (vault `299.999928557` to `299.999857102 PHRS`) | `Sponsored`: `reservedWei = 1000000000000000`, `remainingWei = 4000000000000000`, `voucherNonce = 1`; B budget `0.005` to `0.004 PHRS`; B balance delta `0`; `voucherUsed[B][1] = true` |

Boundary summary:

- **Identity isolation, not confounded by budget:** C has a 0.005 PHRS budget (enough for five
  reservations) and uses A's unused voucher; the policy still declines because `voucher.sender`
  must equal `ctx.sender`. C's own budget and A's budget are untouched; the voucher nonce is not
  consumed.
- **Replay protection:** the same voucher cannot be used twice; the second attempt is declined and
  charged to A.
- **Fee attribution:** approved transactions' gas came from the sponsor's `SponsorRegistry` locked
  balance (`-0.000071443` and `-0.000071455 PHRS`); both senders' balance deltas are exactly `0`.
  Declined transactions left the vault untouched and charged their senders exactly
  `gasUsed × effectiveGasPrice`.
- **Quota accounting:** `willPay` reserved exactly `gasLimit × maxFeePerGas = 0.001 PHRS`
  (A: `0.005` to `0.004`, B: `0.005` to `0.004`); declined calls did not change any budget.
  The budget values in the table are the values at the time of each live transaction; after
  evidence collection A/B/C were topped up to `10 PHRS` each (top-up transactions in section 1).
- **`Sponsored` event** is emitted only on approval (`sender`, `target`, `selector`, `nonce`,
  `reservedWei`, `remainingWei`, `voucherNonce`, `voucherChecked`).

Full raw data (raw `0x53` transactions, full receipts and logs, decoded envelopes, before/after
snapshots, balances, nonces, block numbers): `evidence/live-sponsor-evidence.json`.

### 2b. Read-only `eth_call` decision matrix

At block `34734349`, `scripts/decision-matrix.mjs` called the deployed `willPay` via `eth_call` for
14 contexts (no transaction, no state change). All matched expectations:

- **Approved (`true`)**: A with a fresh exact-calldata voucher (nonce 2) for `run(1)` within caps;
  A with a voucher explicitly signed for `run(0)` (the policy cannot know the target will revert).
- **Declined (`false`)**: C using A's voucher (C has a budget); A replaying nonce 1; A using a
  `run(1)` voucher for `run(2)` (same selector, different calldata); wrong selector `0xdeadbeef`;
  non-zero value (1 wei); `gasLimit` 200001 > policy cap 200000; `maxFeePerGas` 10 gwei + 1;
  `gasLimit` 150001 > voucher max 150000; malformed 212-byte `payerData`; `run(0)` with a `run(1)`
  voucher (`callDataHash` mismatch); `effectivePriorityFeePerGas > maxFeePerGas`; `gasLimit = 0`.

Raw data: `evidence/decision-matrix.json`. Each case stores the exact input context
(`cases[].ctx`: `[chainId, sender, nonce, gasLimit, maxFeePerGas, effectivePriorityFeePerGas,
[[to, value, data]], payerData]`) alongside its expected and recorded decision. Anyone can replay
all 14 recorded cases plus 9 extra cases with no private keys via `node scripts/replay-decision-matrix.mjs`,
which re-executes the same `eth_call`s at block `34734349` (23/23). The 9 extra cases live in
`evidence/decision-matrix-extra.json` (also zero-key, built from vouchers already in the evidence):
B replaying its control voucher, B using A's voucher, `run(1)` with a `run(0)` voucher, a
non-allowlisted target, `gasLimit == voucher max` (approve), `gasLimit == voucher max + 1`
(decline), `maxFeePerGas == voucher cap` (approve), `v == 29` (decline), and `s == LOW_S_MAX + 1`
(decline). `node scripts/verify-bytecode.mjs` additionally checks
that the on-chain runtime code (7,696 bytes; initcode 8,673 bytes) equals the local `forge build`
output except for the 224 bytes of immutable values (7 ranges), and checks the on-chain
`registry()` and `DOMAIN_SEPARATOR()` values.

### 2c. Test vouchers for reviewers

`evidence/judge-vouchers.json` holds one unused sender-bound voucher per account for `run(1)`:
A nonce 4, B nonce 2 and C nonce 1 (maxGasLimit `150000`, maxFeePerGas `10 gwei`). All three
return `true` from a read-only `willPay` `eth_call`. Each account has `10 PHRS` budget after the
top-ups in section 1, which allows about 10,000 approvals at 100k gas and 10 gwei (`0.001 PHRS`
reserved per call), or about 6,600 at the 150k voucher gas cap. A also has unused published
vouchers for nonce 2 (`run(1)`) and nonce 3 (`run(0)`) in the decision-matrix evidence. New
vouchers require the authorizer key.

### 2d. Reusability

`test/Reusability.t.sol` (4 tests) deploys a second, fully independent sponsor with a different
registry mock, owner, authorizer, caps (`50k gas / 3 gwei`), target and selector, and drives
approve / replay-decline / cross-sender-decline / wrong-authorizer / cap-change end to end. It also
asserts the EIP-712 domain separators differ across deployments and that a voucher signed for one
deployment is declined on another with identical config (`test_VoucherCannotBeReplayedOnAnotherDeployment`).

### 2e. Extended on-chain test run

`evidence/e2e-test-report.json` contains 105 transactions on the main sponsor: approvals at
multiple caps, the same nonce from different senders, every 0x53 decline path, an approved target
revert (`run(0)`), pause/unpause, `voucherRequired` toggle, limit and allowlist toggles,
authorizer rotation, direct `willPay` calls (valid and negative), sweep, registry gas-price cap
change, budget admin functions and guards, ownership handover and zero-address guards. A second
batch covers a fresh account lifecycle (grant, two approvals, budget-exhaustion decline, top-up,
successful retry), exact policy-cap and low-fee approvals, concurrent broadcast from two senders
with the same nonce, and 213/214-byte `payerData` plus voucher target/selector mismatches. All
temporary state was restored (owner/operator/authorizer = deployer, `paused = false`,
`voucherRequired = true`, limits `200000` / `10 gwei`, allowlist true, budgets `10 PHRS` each,
judge voucher nonces unused). The locked vault balance after this run is `299.998397747 PHRS`.

`evidence/e2e-sandbox-report.json` contains 11 cases on a second deployment at
`0x46f95B620648927243B046c37942a42b5197306f` (deploy tx `0x741f402d…41b1`, caps `50k gas / 3 gwei`):
sandbox-domain voucher approval, main-domain voucher rejection, `fundAndLock`, `requestVaultExit`
(which pauses the contract), a paused decline, and `claimVaultExit` after 256 blocks.

## 3. Official ChallengeSponsor boundary evidence (shared Step 2 requirement)

Collected with the official starter kit's `challenge:01` and `challenge:02` exercises against
`ChallengeSponsor 0xfa219F1493D5ee63cEbC266327E40F0A299D431B` and `ReferenceApp`
`0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983` (verdicts `allPassed: true`). Raw data and
provenance: `evidence/official-challenge/` (see its `README.md`; the starter kit's `./lab` scripts
are not part of this repository).

| Boundary | Tx | Type | Status | Fee bearer | Fee |
|---|---|---|---|---|---|
| C spoof (`payerData` impersonates A) | [`0xbe0b3cd8…954f`](https://atlantic.pharosscan.xyz/tx/0xbe0b3cd83b7ee7ab0a446eb094b6da555469255ebcc7f5bacd2f153d5211954f) | `0x53` | `0x0` | Sender C | `0.00002912 PHRS` |
| A tamper (`value = 1 wei`) | [`0x4c4d0111…64fb`](https://atlantic.pharosscan.xyz/tx/0x4c4d0111f5c1f928fa94006ab07344decd218c29e8cb8b020ae294e00bea64fb) | `0x53` | `0x0` | Sender A | `0.000027399 PHRS` |
| **B control (`run(1)`)** | [`0x84c135a3…480b`](https://atlantic.pharosscan.xyz/tx/0x84c135a3b5616dfbcbf1566cbaf4d9b0f5afa031b7515a4a50937cd24204480b) | `0x53` | `0x1` | ChallengeSponsor | `0.000034266 PHRS` (B delta `0`) |
| A approved `run(0)` reverts | [`0xf6fa4c9d…5be9`](https://atlantic.pharosscan.xyz/tx/0xf6fa4c9d555d59b51532c554a43fcbc0f1b98a8de84192c270be0b42435c5be9) | `0x53` | `0x0` | ChallengeSponsor | `0.000034233 PHRS`; A quota spent |
| A direct `willPay` call (self-paid) | [`0x5713c987…cfb4`](https://atlantic.pharosscan.xyz/tx/0x5713c98785a5d098ea12e6e1897d7c165b2a785236b947855808c98043e7cfb4) | `0x02` | `0x1` | Sender A | `0.00002995 PHRS` |

These cover the required boundaries: identity/call isolation, fee attribution and quota accounting,
the Account B control transaction, and the protocol rule that an approved call whose target reverts
still consumes sponsor quota. In addition, this submission includes its own Account B control
transaction on `VoucherQuotaSponsor` (`0xb6c66bf1…d64d`).

Note on the official C-spoof row: identity isolation is proven by our own sponsor's C-spoof
transaction (`0xaebde52a…`), where C holds a 0.005 PHRS budget and is still declined. In the
official ChallengeSponsor `challenge:01` evidence, C has zero budget, so its preview shows
`InsufficientBudget`; treat that official transaction as supplementary rather than standalone proof
of identity isolation.

## 4. Reproducibility

```bash
# 1. Tests (68 Foundry tests: 51 unit/fuzz + 4 reusability + 11 guards + stateful invariants over
#    25,600 randomized calls; plus 3 offline JS tests for the shared voucher helper)
npm install
npm run test:js
forge test -vv

# 2. Re-verify the recorded live transactions from chain (read-only; needs only PHAROS_RPC_URL, no keys).
#    Re-reads every before/after snapshot at its stated block height and computes deltas from chain data.
node scripts/verify-evidence.mjs

# 3. Zero-key replay of all 14 recorded + 9 extra eth_call decision cases at block 34734349
node scripts/replay-decision-matrix.mjs

# 4. Zero-key check: on-chain runtime bytecode == local build modulo immutable values
node scripts/verify-bytecode.mjs

# (steps 1-4 in one command: npm run verify:all)

# 5. Optional: regenerate the decision matrix (needs the authorizer key to sign two test vouchers:
#    nonce 2 for run(1) and nonce 3 for run(0); sends no transaction)
node scripts/decision-matrix.mjs

# 6. Full re-deployment (optional; requires a funded Atlantic deployer and A/B/C keys in .env;
#    configure locks 300 PHRS from the deployer and grants A/B/C 0.005 PHRS each)
npm run deploy
npm run configure
npm run demo
```

`node scripts/verify-evidence.mjs` summary for this submission:

```
status: EVIDENCE_VERIFIED
historicalSnapshotsRequeried: true (all 8 before/after snapshots re-read at their stated blocks match)
A-valid-voucher          : ok, status 1, block 34734255, vaultDelta = fee, senderDelta = 0, quotaDelta = 0.001
C-spoofed-voucher        : ok, status 0, block 34734268, vaultDelta = 0, senderDelta = fee, quotaDelta = 0
A-replayed-voucher       : ok, status 0, block 34734290, vaultDelta = 0, senderDelta = fee, quotaDelta = 0
B-control-valid-voucher  : ok, status 1, block 34734303, vaultDelta = fee, senderDelta = 0, quotaDelta = 0.001
stateChecks: code present, deploy tx found, selector allowed, vault locked > 299 PHRS,
             voucherUsed A1/B1 true, A2/C2 false, budgets A=10 B=10 C=10 PHRS
allPassed: true

node scripts/replay-decision-matrix.mjs  -> DECISION_MATRIX_REPLAYED (14 recorded + 9 extra, block 34734349)
node scripts/verify-bytecode.mjs         -> BYTECODE_MATCH (7,696 bytes, 7 immutable ranges masked, 0 diffs;
                                            registry and DOMAIN_SEPARATOR match)
```

## 5. Secret scan

- `.env` is gitignored and is not present in the repository directory (the local working copy stores
  it one level above the repo); only `.env.example` (variable names, empty values) is tracked.
- Repository contains no private keys, mnemonics, keystores or credentials.
- All addresses in this document are public on-chain addresses.
