# Submission Proof — VoucherQuotaSponsor (Track 1)

- **Track:** Track 1 — Custom `willPay` Policy Contract
- **Network:** Pharos Atlantic Testnet, Chain ID `688689` (native gas token PHRS)
- **Sponsor contract:** `0x8FD36DB43E6a91989f1295ca7e67f4253De9bFce`
- **Deploy tx:** `0xd337e71963fea5a28cd3b56cfcc94e414d00086bbbc8bdc3c02d098715713a1c` (block `34654922`)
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
| Deploy (`registry`, owner, authorizer, maxGas `200000`, maxFee `10 gwei`) | `0xd337e719…3a1c` | `34654922` | `paused=false`, `voucherRequired=true`, deploy gas `1801926` |
| `setTargetSelector(ReferenceApp, 0xa444f5e9, true)` | `0x45db0297…e908` | `34654963` | only `run(uint256)` on ReferenceApp allowed |
| `setVaultMaxGasPrice(10 gwei)` | `0xcfd38d5d…3d74` | `34654973` | registry cap = `10 gwei` |
| `fundAndLock(300 PHRS)` | `0x0e72be0c…a833` | `34654982` | `lockedBalanceOf(sponsor) = 300 PHRS` (water level at 10 gwei ≈ 200) |
| `grantBudget(A, 0.005 PHRS)` | `0xb303198c…5fc3` | `34654995` | A budget = `0.005 PHRS` |
| `grantBudget(B, 0.005 PHRS)` | `0x45bfde78…c563` | `34655005` | B budget = `0.005 PHRS` |
| `grantBudget(C, 0.005 PHRS)` | `0x0ef2cf5f…3711` | `34655015` | C budget = `0.005 PHRS` (C has a budget on purpose — see below) |

Records: `deployments/atlantic.json`, `deployments/atlantic-config.json`.

## 2. Live boundary evidence against our own sponsor

Three exact-calldata EIP-712 vouchers were issued by the authorizer (domain `VoucherQuotaSponsor`
v1, chain `688689`, verifying contract = sponsor):

- A, nonce 1 — `run(1)`, maxGasLimit `150000`, maxFeePerGas `10 gwei`
- A, nonce 2 — `run(1)`, same caps (kept unused; used by C in the spoof case)
- B, nonce 1 — `run(1)`, same caps

Each voucher also commits to `callDataHash = keccak256(run(1))`; `payerData` is 213 bytes
(`r||s||v` signature appended). Every transaction used `gasLimit = 100000`, `maxFeePerGas = 10 gwei`,
`value = 0`, target `ReferenceApp.run(1)`, `payer = 0x8FD3…bFce`. Reservation =
`100000 × 10 gwei = 0.001 PHRS`.

| Case | Tx | Block | Status | Gas used | Fee bearer | Quota / balance evidence |
|---|---|---|---|---|---|---|
| **A + valid voucher (nonce 1)** | [`0x195caf61…d20a`](https://atlantic.pharosscan.xyz/tx/0x195caf619d589918db55e2ddf0ec6887491cd19047f357295344a19fdcaad20a) | `34655047` | `0x1` | `71397` (`0.000071397 PHRS`) | **Sponsor** (vault `300 → 299.999928603 PHRS`) | `Sponsored`: `reservedWei = 1000000000000000`, `remainingWei = 4000000000000000`, `voucherNonce = 1`; A budget `0.005 → 0.004 PHRS`; A balance delta `0`; `voucherUsed[A][1] = true` |
| **C + A's unused voucher (nonce 2)** | [`0x835b6562…9545`](https://atlantic.pharosscan.xyz/tx/0x835b6562597f2674e65dae19c9ed5eca78b75f601cb12667f8da3956094e9545) | `34655060` | `0x0` | `38498` (`0.000038498 PHRS`) | **Sender C** (`0.019912318 → 0.01987382 PHRS`) | **C has a 0.005 PHRS budget**, so the decline is identity isolation (`voucher.sender = A != C`), not an empty budget; C budget unchanged at `0.005 PHRS`; `voucherUsed[A][2]` and `voucherUsed[C][2]` stay `false`; no `Sponsored` log; sponsor vault unchanged |
| **A + replayed voucher (nonce 1)** | [`0xcda3f228…8eac`](https://atlantic.pharosscan.xyz/tx/0xcda3f2284d0e014660b8745948ba2869b8f479150b7e5a306101862bfe408eac) | `34655081` | `0x0` | `41520` (`0.00004152 PHRS`) | **Sender A** (`0.019881243 → 0.019839723 PHRS`) | declined (`voucherUsed[A][1]`); no `Sponsored` log; A budget unchanged at `0.004 PHRS`; sponsor vault unchanged |
| **B control + valid voucher (nonce 1)** | [`0xe430ab8b…6dbb`](https://atlantic.pharosscan.xyz/tx/0xe430ab8baa68d040886d99d6e0959754baa81c43e645524626a1683969536dbb) | `34655104` | `0x1` | `71401` (`0.000071401 PHRS`) | **Sponsor** (vault `299.999928603 → 299.999857202 PHRS`) | `Sponsored`: `reservedWei = 1000000000000000`, `remainingWei = 4000000000000000`, `voucherNonce = 1`; B budget `0.005 → 0.004 PHRS`; B balance delta `0`; `voucherUsed[B][1] = true` |

Boundary summary:

- **Identity isolation, not confounded by budget:** C has a 0.005 PHRS budget (enough for five
  reservations) and uses A's unused voucher; the policy still declines because `voucher.sender`
  must equal `ctx.sender`. C's own budget and A's budget are untouched; the voucher nonce is not
  consumed.
- **Replay protection:** the same voucher cannot be used twice; the second attempt is declined and
  charged to A.
- **Fee attribution:** approved transactions' gas came from the sponsor's `SponsorRegistry` locked
  balance (`-0.000071397` and `-0.000071401 PHRS`); both senders' balance deltas are exactly `0`.
  Declined transactions left the vault untouched and charged their senders exactly
  `gasUsed × effectiveGasPrice`.
- **Quota accounting:** `willPay` reserved exactly `gasLimit × maxFeePerGas = 0.001 PHRS`
  (A: `0.005 → 0.004`, B: `0.005 → 0.004`); declined calls did not change any budget.
- **`Sponsored` event** is emitted only on approval (`sender`, `target`, `selector`, `nonce`,
  `reservedWei`, `remainingWei`, `voucherNonce`, `voucherChecked`).

Full raw data (raw `0x53` transactions, full receipts and logs, decoded envelopes, before/after
snapshots, balances, nonces, block numbers): `evidence/live-sponsor-evidence.json`.

### 2b. Read-only `eth_call` decision matrix

At block `34656140`, `scripts/decision-matrix.mjs` called the deployed `willPay` via `eth_call` for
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
which re-executes the same `eth_call`s at block `34656140` (23/23). The 9 extra cases live in
`evidence/decision-matrix-extra.json` (also zero-key, built from vouchers already in the evidence):
B replaying its control voucher, B using A's voucher, `run(1)` with a `run(0)` voucher, a
non-allowlisted target, `gasLimit == voucher max` (approve), `gasLimit == voucher max + 1`
(decline), `maxFeePerGas == voucher cap` (approve), `v == 29` (decline), and `s == LOW_S_MAX + 1`
(decline). `node scripts/verify-bytecode.mjs` additionally checks
that the on-chain runtime code (7,580 bytes; initcode 8,557 bytes) equals the local `forge build`
output except for the 224 bytes of immutable values (7 ranges).

### 2c. Reusability

`test/Reusability.t.sol` (4 tests) deploys a second, fully independent sponsor with a different
registry mock, owner, authorizer, caps (`50k gas / 3 gwei`), target and selector, and drives
approve / replay-decline / cross-sender-decline / wrong-authorizer / cap-change end to end. It also
asserts the EIP-712 domain separators differ across deployments and that a voucher signed for one
deployment is declined on another with identical config (`test_VoucherCannotBeReplayedOnAnotherDeployment`).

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
transaction on `VoucherQuotaSponsor` (`0xe430ab8b…6dbb`).

Note on the official C-spoof row: identity isolation is proven by our own sponsor's C-spoof
transaction (`0x835b6562…`), where C holds a 0.005 PHRS budget and is still declined. In the
official ChallengeSponsor `challenge:01` evidence, C has zero budget, so its preview shows
`InsufficientBudget`; treat that official transaction as supplementary rather than standalone proof
of identity isolation.

## 4. Reproducibility

```bash
# 1. Tests (66 Foundry tests: 50 unit/fuzz + 4 reusability + 10 guards + stateful invariants over
#    25,600 randomized calls; plus 3 offline JS tests for the shared voucher helper)
npm install
npm run test:js
forge test -vv

# 2. Re-verify the recorded live transactions from chain (read-only; needs only PHAROS_RPC_URL, no keys).
#    Re-reads every before/after snapshot at its stated block height and computes deltas from chain data.
node scripts/verify-evidence.mjs

# 3. Zero-key replay of all 14 recorded + 9 extra eth_call decision cases at block 34656140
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
A-valid-voucher          : ok, status 1, block 34655047, vaultDelta = fee, senderDelta = 0, quotaDelta = 0.001
C-spoofed-voucher        : ok, status 0, block 34655060, vaultDelta = 0, senderDelta = fee, quotaDelta = 0
A-replayed-voucher       : ok, status 0, block 34655081, vaultDelta = 0, senderDelta = fee, quotaDelta = 0
B-control-valid-voucher  : ok, status 1, block 34655104, vaultDelta = fee, senderDelta = 0, quotaDelta = 0.001
stateChecks: code present, deploy tx found, selector allowed, vault locked > 299 PHRS,
             voucherUsed A1/B1 true, A2/C2 false, budgets A=0.004 B=0.004 C=0.005
allPassed: true

node scripts/replay-decision-matrix.mjs  -> DECISION_MATRIX_REPLAYED (14 recorded + 9 extra, block 34656140)
node scripts/verify-bytecode.mjs         -> BYTECODE_MATCH (7,580 bytes, 7 immutable ranges masked, 0 diffs)
```

## 5. Secret scan

- `.env` is gitignored and is not present in the repository directory (the local working copy stores
  it one level above the repo); only `.env.example` (variable names, empty values) is tracked.
- Repository contains no private keys, mnemonics, keystores or credentials.
- All addresses in this document are public on-chain addresses.
