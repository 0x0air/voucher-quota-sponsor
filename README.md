# VoucherQuotaSponsor

A reusable **Track 1** sponsor policy contract for **Pharos Atlantic Testnet** native sponsored
transactions (type `0x53`, Atlantic v0.19.0, chain ID `688689`).

It implements `ISponsor.willPay(PaymentContext)` (selector `0x1e0cf379`) with target/selector
allowlists, per-call gas and fee caps, per-sender quotas, and **EIP-712 vouchers carried in
`payerData`**. Every write on the sponsorship path is keyed by `msg.sender`, so transactions from
different senders never touch a shared storage slot and stay parallel.

- **Contract (deployed):** [`0xC8Ad8A85E5eA27F4A7b1EecCB6fD71cf1F9E81b7`](https://atlantic.pharosscan.xyz/address/0xC8Ad8A85E5eA27F4A7b1EecCB6fD71cf1F9E81b7)
- **Deploy tx:** [`0xb424dbf7…984a`](https://atlantic.pharosscan.xyz/tx/0xb424dbf701bf775f7cf7c0f2e56c316c01099f9c2c075cbd503283999213984a) (block `34734126`)
- **Explorer:** https://atlantic.pharosscan.xyz
- **License:** Apache-2.0

---

## Reviewer 3-minute path

1. **One command, zero keys** (only `PHAROS_RPC_URL`): `npm run verify:all` — 3 offline JS tests + 68 Foundry tests,
   `verify-evidence.mjs` (re-reads every receipt and before/after snapshot at its stated block
   height), `replay-decision-matrix.mjs` (14 recorded + 9 extra `eth_call` cases at block `34734349`),
   and `verify-bytecode.mjs` (on-chain runtime code == local build modulo 7 immutable words, plus
   on-chain `registry()` / `DOMAIN_SEPARATOR()` checks).
2. **Boundaries on our own sponsor** (300 PHRS locked; A/B/C each 0.005 PHRS):
   - Identity isolation: `0xaebde52a…115e` — C **with its own budget** uses A's unused voucher (nonce 2) → declined, C pays, A/B quotas untouched.
   - Replay protection: `0xbaf0d1b2…be55` — A reuses voucher nonce 1 → declined, A pays, quota unchanged.
   - Approved control: `0xb6c66bf1…d64d` — B's valid voucher → status `0x1`, B balance delta `0`, sponsor pays.
   - Valid A path: `0xd3241495…36e2` — status `0x1`, sponsor pays `0.000071443 PHRS`, quota `0.005 → 0.004`.
3. **Official ChallengeSponsor evidence** (`challenge:01/02`, B control `0x84c135a3…480b`):
   `evidence/official-challenge/`.
4. **Bytecode:** runtime `7,696` bytes on chain, identical to `forge build` except 224 bytes of
   immutable values (7 ranges); initcode `8,673` bytes.
5. **Full attribution + exact commands:** `SUBMISSION_PROOF.md`.

### Threat model at a glance

| Attack | Mitigation | Evidence |
|---|---|---|
| Impersonate a sender | `ctx.sender == msg.sender` | on-chain C-spoof `0xaebd…` |
| Use someone else's voucher | EIP-712 voucher binds `sender` | on-chain C-spoof + matrix `C-uses-A-voucher` |
| Replay a voucher | single-use `(sender, nonce)` | on-chain `0xbaf0…` + matrix |
| Change calldata (same selector) | `keccak256(callData)` committed in voucher | matrix `wrong-calldata` / `run0-with-run1-voucher` |
| Change target / selector / value / gas / fee | allowlist + caps + `value == 0` | matrix rows + unit tests |
| Cross-contract voucher replay | EIP-712 domain binds `verifyingContract` | `test_VoucherCannotBeReplayedOnAnotherDeployment` |
| Parallel-execution conflict | writes only sender slots 5 / 7 | `test_ParallelWriteSetsAreDisjoint` |

---

## Why this submission stands out

- **EIP-712 exact-call voucher layer**: a per-transaction authorization bound to sender, target,
  selector, gas/fee caps, `keccak256(callData)` and a single-use per-sender nonce, signed by a
  rotatable `authorizer`. Budgets alone only answer "how much can this sender spend"; vouchers
  answer "which exact calldata is approved" — e.g. a voucher for `run(1)` cannot be reused for
  `run(0)` even though both share selector `0xa444f5e9`.
- **Provable parallel safety**: not a claim — `test_ParallelWriteSetsAreDisjoint` records storage
  accesses with `vm.record()` and asserts `willPay` writes exactly `remainingBudgetWei[sender]`
  (slot 5) and `voucherUsed[sender][nonce]` (slot 7), with disjoint write sets across senders.
- **Deterministic by construction**: no `block.timestamp` / `block.number` / `blockhash`, no
  external calls (only the `ecrecover` precompile); fixed 213-byte `payerData` parsing that returns
  `false` instead of reverting on any malformed input (fuzz-tested with arbitrary bytes).
- **Self-funded live sponsor**: 300 PHRS locked in `SponsorRegistry`, four real `0x53`
  transactions (A valid voucher, C with A's unused voucher, A replay, B control) with full fee
  attribution, plus a 14-case read-only `eth_call` decision matrix executed against the deployed
  bytecode.
- **Shared Step 2 evidence**: official ChallengeSponsor `challenge:01` / `challenge:02` and the
  Account B control transaction.
- **Reusability proven, not claimed**: `test/Reusability.t.sol` deploys a second, fully independent
  sponsor (different registry, owner, authorizer, caps `50k gas / 3 gwei`, target and selector) and
  drives approve / replay-decline / cross-sender-decline / cap-change end to end; a voucher signed
  for one deployment is rejected on another with identical config (EIP-712 domain binding).
- **68 Foundry tests + 3 JS tests**: 51 unit/fuzz tests, 4 reusability tests, 11 guard tests
  (zero-address/zero-value reverts, overflow guard, zero-signer voucher, rejecting sweep, zero top-up), and a
  stateful invariant suite (3 invariants over 25,600 randomized calls across `willPay` + admin
  `topUp` / `revokeBudget` / `setLimits` / `pause`, 0 reverts); **100% line / statement / branch /
  function coverage** on `VoucherQuotaSponsor.sol`; 3 offline JS tests for the shared voucher helper.

### Compared with the Track 1 starter template

| Capability | Starter `QuotaGuardSponsorTemplate` | VoucherQuotaSponsor |
|---|---|---|
| Target/selector allowlist, `value == 0`, single call, gas cap | yes | yes |
| Per-sender budget, one-time grant, top-up/revoke | yes | yes |
| Off-chain authorization | — | EIP-712 voucher bound to sender, target, selector, gas/fee caps, nonce and **`keccak256(callData)`**; single-use per-sender nonce; rotatable authorizer |
| Argument-level control | selector only | `callDataHash` rejects same-selector different-calldata (e.g. `run(0)` with a `run(1)` voucher) |
| Parallel-safety evidence | comments only | `vm.record()` test asserting the exact sender-scoped slots and disjoint write sets |
| Malformed `payerData` | — | fuzz-tested: always returns `false`, never reverts |
| Admin hygiene | basic | operator matrix, ownership transfer moves a default operator, zero grants rejected, pause/unpause split, vault exit helpers |
| Reusability proof | — | second independent deployment (different registry/owner/authorizer/caps/target/selector) + cross-deployment voucher rejection |
| Tests | — | 68 Foundry tests + 3 JS tests (incl. reusability, guards, stateful invariants, 100% contract coverage) |
| Live evidence | — | 300 PHRS locked; 4 real `0x53` txs (A valid, C with A's unused voucher while C has budget, A replay, B control) + 14-case `eth_call` matrix + official ChallengeSponsor evidence |

---

## What it does

`willPay(ctx)` approves a sponsored transaction only when **all** of the following hold:

| # | Rule | Why |
|---|---|---|
| 1 | `ctx.sender == msg.sender` | The node calls `willPay` as the real sender. A direct caller can only describe itself, so nobody can spend someone else's voucher or quota. |
| 2 | not `paused` | Emergency stop (operator can pause; only owner can unpause). |
| 3 | `ctx.chainId == block.chainid` | No cross-chain replay. |
| 4 | exactly one call, `value == 0` | No batched calls, no native transfers under sponsorship. |
| 5 | `target` + 4-byte `selector` allowlisted | Only the intended contract function can be sponsored. |
| 6 | `0 < ctx.gasLimit <= maxGasLimitPerTx` | Blocks gas-limit griefing (reservation is `gasLimit * maxFeePerGas`). |
| 7 | `ctx.maxFeePerGas <= maxFeePerGasCap` | Hard fee ceiling. |
| 8 | valid EIP-712 voucher in `payerData` (when `voucherRequired`) | Binds this exact sender, target, selector, gas/fee caps, `keccak256(callData)` and a single-use nonce to an off-chain `authorizer` signature. |
| 9 | `remainingBudgetWei[msg.sender] >= gasLimit * maxFeePerGas` | Per-sender budget; reserved upfront. |

Declines **return `false`** (never revert), so `eth_call` previews see a clean decision. Malformed
`payerData` also returns `false` — fuzz-tested with arbitrary bytes.

### Quota accounting

Approval reserves `gasLimit * maxFeePerGas` from `remainingBudgetWei[sender]`. There is no refund of
unused reservation inside `willPay` (the protocol settles `gasUsed * effectiveGasPrice` from the
sponsor's `SponsorRegistry` balance). Approved calls whose target later reverts still consume quota —
that is the protocol rule, demonstrated on-chain by the official ChallengeSponsor exercise 02 below.

### Parallel-execution safety

`willPay` writes only per-sender slots:

- `remainingBudgetWei[msg.sender]` — always
- `voucherUsed[msg.sender][voucherNonce]` — only in voucher mode (one write in direct mode)

Configuration is read-only during `willPay`. No global counter, no `lastSponsoredBlock`, no shared
slot. `test/VoucherQuotaSponsor.t.sol::test_ParallelWriteSetsAreDisjoint` records storage accesses
with `vm.record()` / `vm.accesses()` and asserts the voucher-mode write set is exactly
`remainingBudgetWei[sender]` (slot 5) and `voucherUsed[sender][nonce]` (slot 7), with disjoint sets
across senders.

### Determinism

`willPay` reads no `block.timestamp`, `block.number` or `blockhash` and makes no external calls; the
only precompile used is `ecrecover`. Every node reaches the same decision.

---

## EIP-712 voucher

Domain:

```json
{
  "name": "VoucherQuotaSponsor",
  "version": "1",
  "chainId": 688689,
  "verifyingContract": "<sponsor address>"
}
```

Types:

```
Voucher(address sender,address target,bytes4 selector,uint64 maxGasLimit,uint256 maxFeePerGas,uint256 nonce,bytes32 callDataHash)
```

`callDataHash = keccak256(callData)` binds the voucher to the exact calldata (not just the 4-byte
selector). `payerData` is a fixed **213-byte** packed payload (no ABI padding):

| Offset | Size | Field |
|---|---|---|
| 0 | 20 | `address sender` |
| 20 | 20 | `address target` |
| 40 | 4 | `bytes4 selector` |
| 44 | 8 | `uint64 maxGasLimit` |
| 52 | 32 | `uint256 maxFeePerGas` |
| 84 | 32 | `uint256 nonce` |
| 116 | 32 | `bytes32 callDataHash = keccak256(callData)` |
| 148 | 32 | `bytes32 r` |
| 180 | 32 | `bytes32 s` |
| 212 | 1 | `uint8 v` (27/28, EIP-2 low-s enforced) |

The contract requires the voucher's `sender`, `target`, `selector` to match the context,
`keccak256(callData) == voucher.callDataHash`, and `ctx.gasLimit <= voucher.maxGasLimit`,
`ctx.maxFeePerGas <= voucher.maxFeePerGas`. Each `sender` + `nonce` pair can be consumed once.

Issue a voucher offline:

```bash
node scripts/issue-voucher.mjs \
  --sender 0x... --target 0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983 \
  --data 0xa444f5e90000000000000000000000000000000000000000000000000000000000000001 \
  --max-gas 150000 --max-fee-gwei 10 --nonce 1
```

## Use it from your own app

1. Issue a voucher for the exact calldata (`issue-voucher.mjs`, above) — it produces the 213-byte `payerData`.
2. Sign the `0x53` envelope with the vendored encoder and broadcast it:

```js
import { ethers } from 'ethers';
import { signSponsoredTransaction } from './scripts/lib/sponsored_tx.js';

const provider = new ethers.JsonRpcProvider('https://atlantic.dplabs-internal.com');
const sender = new ethers.Wallet(process.env.SENDER_KEY, provider);
const tx = {
  chainId: 688689n,
  nonce: await provider.getTransactionCount(sender.address, 'pending'),
  maxPriorityFeePerGas: 0n,
  maxFeePerGas: 10_000_000_000n, // <= policy cap and voucher cap
  gasLimit: 100_000n, // <= maxGasLimitPerTx
  to: '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983', // allowlisted target
  value: 0n,
  data: '0xa444f5e9…', // allowlisted selector; the voucher binds keccak256(data)
  accessList: [],
  payer: '0xC8Ad8A85E5eA27F4A7b1EecCB6fD71cf1F9E81b7',
  payerData, // 213-byte voucher from issue-voucher.mjs
};
const { raw, hash } = signSponsoredTransaction(sender, tx);
await provider.send('eth_sendRawTransaction', [raw]);
console.log(hash);
```

3. Preview before broadcasting with `eth_call` (`from: sender`, `payer`, `payerData`), or replay the
   recorded decision matrix (`node scripts/replay-decision-matrix.mjs`).

---

## Repository layout

```
src/VoucherQuotaSponsor.sol        # policy contract (ISponsor implementation)
src/interfaces/ISponsor.sol        # official 8-field PaymentContext + registry ABI
test/VoucherQuotaSponsor.t.sol     # 51 unit/fuzz tests
test/VoucherQuotaSponsorInvariant.t.sol # stateful invariant suite (3 invariants, 25,600 calls)
test/Reusability.t.sol             # 4 tests: second independent deployment + cross-deployment isolation
test/Guards.t.sol                  # 11 tests: zero-address/zero-value reverts, overflow, zero-signer, sweep, zero top-up
test/js/voucher.test.mjs           # 3 offline JS tests for the shared voucher helper
test/mocks/MockSponsorRegistry.sol
scripts/deploy.mjs                 # deploy to Atlantic
scripts/configure.mjs              # allowlist + gas cap + lock 300 PHRS + grant A/B/C budgets
scripts/live-demo.mjs              # 4 live 0x53 cases (A valid, C spoof, A replay, B control)
scripts/decision-matrix.mjs        # read-only eth_call decision matrix at a stated block
scripts/replay-decision-matrix.mjs # zero-key replay of 14 recorded + 9 extra matrix cases at block 34734349
scripts/verify-bytecode.mjs        # zero-key: on-chain runtime code == local build modulo immutables
scripts/verify-evidence.mjs        # read-only re-verification of the recorded txs (no keys needed)
scripts/issue-voucher.mjs          # offline EIP-712 voucher issuer
scripts/lib/sponsored_tx.js        # 0x53 RLP encoder (vendored from official starter kit, Apache-2.0)
scripts/lib/voucher.mjs            # shared EIP-712 voucher helpers (sign / pack / decode 213-byte payerData)
evidence/live-sponsor-evidence.json
evidence/decision-matrix.json      # 14 recorded eth_call decisions against the deployed bytecode (no tx)
evidence/decision-matrix-extra.json # 9 extra zero-key boundary cases at the same block (no tx)
evidence/official-challenge/       # ChallengeSponsor boundary evidence (challenge 01/02 + B control)
deployments/atlantic.json          # deploy record
deployments/atlantic-config.json   # configuration txs and state
SUBMISSION_PROOF.md                # evidence + fee attribution
DESIGN.md                          # threat model, invariants, design notes
```

---

## Quickstart

Requirements: Node >= 18.18, [Foundry](https://book.getfoundry.sh/) **>= 1.10** (`forge --version`;
upgrade with `foundryup`), solc `0.8.24` (downloaded automatically on first build; network needed),
an Atlantic key set.

```bash
# Keep keys OUTSIDE the repository: copy to the parent file that loadEnv() also reads.
cp .env.example ../.env.voucher-quota-sponsor   # fill PRIVATE_KEY_DEPLOYER / _A / _B / _C
# (PHAROS_ENV_FILE=<path>, ./.env and ../.env.voucher-quota-sponsor are all supported; .env is gitignored)
npm install
npm run test:js             # 3 offline tests for scripts/lib/voucher.mjs (no network)
forge test -vv              # 68 tests (51 unit/fuzz + 4 reusability + 11 guards + invariant suite)
npm run deploy              # writes deployments/atlantic.json
npm run configure           # allowlist, cap, lock 300 PHRS, grant A/B/C 0.005 PHRS each
npm run demo                # live 0x53: A valid / C spoof / A replay / B control
npm run verify:all          # JS tests + forge test + verify-evidence + replay + bytecode (zero-key)
node scripts/verify-evidence.mjs        # read-only; needs only PHAROS_RPC_URL
node scripts/replay-decision-matrix.mjs # read-only; needs only PHAROS_RPC_URL, 14 recorded + 9 extra cases
node scripts/decision-matrix.mjs        # optional regenerate: needs authorizer key, signs two test vouchers (no tx)
```

Reproduction notes:

- `.env` placement: `loadEnv()` reads `PHAROS_ENV_FILE`, then `./.env`, then `../.env.voucher-quota-sponsor`.
  The repository directory itself contains no `.env`; when submitting, export with `git archive`
  rather than zipping the parent directory (which also contains the starter kit's own `.env`).
- **Zero-key path for reviewers:** `npm run verify:all` runs the offline JS tests and the Foundry
  suite, re-reads every live
  transaction/snapshot from chain at its stated block height, replays all 14 recorded `eth_call`
  matrix cases plus 9 extra zero-key cases at block `34734349`, and checks the deployed bytecode —
  no private keys are needed, only `PHAROS_RPC_URL`.
- `decision-matrix.mjs` is the generator: it sends no transaction but needs `PRIVATE_KEY_DEPLOYER`
  (the authorizer) to sign two test vouchers (nonce 2 for `run(1)`, nonce 3 for `run(0)`); A/C
  addresses come from `evidence/live-sponsor-evidence.json` and the script checks that `authorizer()`
  matches the signing key. Reviewers should use `replay-decision-matrix.mjs` instead.
- `configure.mjs` locks **300 PHRS** from the deployer wallet (per the official starter kit, the water
  level at 10 gwei is ≈ 200 PHRS and at 20 gwei ≈ 400 PHRS); use a funded Atlantic deployer or adjust
  `LOCK_TARGET`. If an account is already granted but below 0.005 PHRS, `configure` tops it up with a
  deterministic batch id.
- `live-demo.mjs` is a one-shot script against a fresh deployment: voucher nonce 1 is consumed by
  the first run, so a second run on the same contract will (correctly) decline. Redeploy or issue a
  new voucher nonce.
- Scripts enforce the official public RPC host `atlantic.dplabs-internal.com` (no arbitrary URLs) and
  verify the real chain id (`eth_chainId` = 688689) before doing anything.

---

## Live on-chain evidence (our sponsor, Atlantic `688689`)

Deployed at `0xC8Ad8A85E5eA27F4A7b1EecCB6fD71cf1F9E81b7`; policy configured with
`maxGasLimitPerTx = 200000`, `maxFeePerGasCap = 10 gwei`, ReferenceApp `run(uint256)`
(`0xa444f5e9`) allowlisted, `300 PHRS` locked in `SponsorRegistry`, and **A / B / C each granted
`0.005 PHRS` budget**. Exact-calldata EIP-712 vouchers were issued for A (nonces 1 and 2) and B
(nonce 1); four `0x53` transactions were sent:

| Case | Tx | Block | Status | Who paid gas | Effect |
|---|---|---|---|---|---|
| **A + valid voucher (nonce 1)** | [`0xd3241495…36e2`](https://atlantic.pharosscan.xyz/tx/0xd32414959c79813dbbcb7a93359bc9d2d622ca08fa8b68e783c76040020636e2) | `34734255` | `0x1` | **Sponsor** (`0.000071443 PHRS`) | `Sponsored`: `reservedWei = 0.001`, `remainingWei = 0.004 PHRS`; A balance delta `0`; `voucherUsed[A][1] = true` |
| **C + A's unused voucher (nonce 2)** | [`0xaebde52a…115e`](https://atlantic.pharosscan.xyz/tx/0xaebde52a6c84d703cd8feb0f957c465d9d86647e603716f0bb4e8031525b115e) | `34734268` | `0x0` | **C** (`0.000038552 PHRS`) | declined (`voucher.sender = A != C`); **C had a 0.005 PHRS budget**, so this is identity isolation, not an empty budget; C budget unchanged; `voucherUsed[A][2]` stays `false`; no `Sponsored` log; vault untouched |
| **A + replayed voucher (nonce 1)** | [`0xbaf0d1b2…be55`](https://atlantic.pharosscan.xyz/tx/0xbaf0d1b222fe6e6fb45c009f7706e752482fe10bfcf8234d2d6e577c4bc4be55) | `34734290` | `0x0` | **A** (`0.000041566 PHRS`) | declined (`voucherUsed[A][1]`); A quota unchanged at `0.004 PHRS`; vault untouched |
| **B control + valid voucher (nonce 1)** | [`0xb6c66bf1…d64d`](https://atlantic.pharosscan.xyz/tx/0xb6c66bf11f5c11b9c6adfbc05fa4d1d8b36dd0ac598425b1c724af29b612d64d) | `34734303` | `0x1` | **Sponsor** (`0.000071455 PHRS`) | `Sponsored`: `reservedWei = 0.001`, `remainingWei = 0.004 PHRS`; B balance delta `0`; B budget `0.005 → 0.004 PHRS`; `voucherUsed[B][1] = true` |

Vault after the two approved calls: `300 → 299.999857102 PHRS` (exactly the sum of the two actual
fees); the two declined calls left the vault untouched. All 21 live checks pass
(`evidence/live-sponsor-evidence.json`), and `node scripts/verify-evidence.mjs` re-verifies every
receipt, raw `0x53` envelope, `Sponsored` event, fee attribution and current quota state.

Configuration transactions: deploy `0xb424dbf7…` (block `34734126`), allowlist `0x8a427207…`
(block `34734150`), gas cap `0x592fbd13…` (block `34734160`), lock `300 PHRS` `0x75a5ca92…`
(block `34734169`), grant A `0xce715cdb…` (block `34734179`), grant B `0x728786e6…`
(block `34734189`), grant C `0x1004e847…` (block `34734199`). Full records:
`deployments/atlantic.json`, `deployments/atlantic-config.json`.

### Official ChallengeSponsor boundary evidence

Reused from the official starter kit's `challenge:01` / `challenge:02` exercises (all
`allPassed: true`, fee attribution in `evidence/official-challenge/SUBMISSION_PROOF.md`):

| Boundary | Tx | Status | Fee bearer |
|---|---|---|---|
| C spoof (`payerData` impersonation) | `0xbe0b3cd8…` | `0x0` | Sender C |
| A tamper (`value = 1 wei`) | `0x4c4d0111…` | `0x0` | Sender A |
| **B control (`run(1)`)** | `0x84c135a3…` | `0x1` | ChallengeSponsor (sender B delta `0`) |
| A approved `run(0)` reverts | `0xf6fa4c9d…` | `0x0` | ChallengeSponsor (quota still spent) |
| A direct `willPay` call (self-paid `0x02`) | `0x5713c987…` | `0x1` | Sender A |

See `SUBMISSION_PROOF.md` for full attribution, block numbers and reproduction commands.

Note on the official C-spoof row: identity isolation is proven by **our own sponsor's C-spoof
transaction** (`0xaebde52a…`), where C holds a 0.005 PHRS budget and is still declined. In the
official ChallengeSponsor `challenge:01` evidence, C has zero budget, so its preview shows
`InsufficientBudget`; treat that official transaction as supplementary rather than standalone
proof of identity isolation.

### Read-only `eth_call` decision matrix

At block `34734349`, `scripts/decision-matrix.mjs` called the deployed `willPay` via `eth_call` from
different senders/contexts (no transaction, no state change). All 14 cases matched expectations:

| Case | from | Expected | Result |
|---|---|---|---|
| Fresh voucher (nonce 2) for `run(1)`, within caps | A | approve | `true` |
| C uses A's voucher (C has a 0.005 PHRS budget) | C | decline | `false` |
| Replayed voucher (nonce 1) | A | decline | `false` |
| Wrong calldata, same selector: voucher for `run(1)`, call `run(2)` | A | decline | `false` |
| Wrong selector (`0xdeadbeef`) | A | decline | `false` |
| Non-zero value (1 wei) | A | decline | `false` |
| `gasLimit` 200001 > policy cap | A | decline | `false` |
| `maxFeePerGas` 10 gwei + 1 | A | decline | `false` |
| `gasLimit` 150001 > voucher max | A | decline | `false` |
| Malformed 212-byte `payerData` | A | decline | `false` |
| `run(0)` with a voucher signed for `run(1)` | A | decline | `false` — `callDataHash` mismatch blocks the revert-prone call |
| `run(0)` with a voucher signed for `run(0)` | A | approve | `true` — the policy cannot know the target will revert; the authorizer must not sign it |
| `effectivePriorityFeePerGas` > `maxFeePerGas` | A | decline | `false` |
| `gasLimit = 0` | A | decline | `false` |

Raw data: `evidence/decision-matrix.json` (14 recorded cases, each with its exact input `ctx`).

Extra zero-key cases in `evidence/decision-matrix-extra.json` (same block `34734349`, no
transaction, built from vouchers already in the evidence): B replaying its control voucher, B using
A's voucher, `run(1)` with a `run(0)` voucher, non-allowlisted target, `gasLimit == voucher max`
(approve), `gasLimit == voucher max + 1` (decline), `maxFeePerGas == voucher cap` (approve), `v` byte
= 29 (decline), and `s = LOW_S_MAX + 1` (decline) — 9/9 match. `node scripts/replay-decision-matrix.mjs`
replays all 23 cases (14 recorded + 9 extra) with no private keys.

### Gas

`forge test --gas-report`: `willPay` min `24291`, avg `32671`, median `28950`, max `73582` gas.
The live approved `run(1)` transactions used `71443` (A) and `71455` (B) gas total (envelope +
`willPay` + target). Deployment cost `1826970` gas; runtime bytecode `7,696` bytes (matches on-chain
`eth_getCode`); initcode `8,673` bytes.

---

## Security notes

- **No private keys in this repository.** `.env` is gitignored (and the local working copy keeps its
  `.env` outside the repository directory); `.env.example` lists variable names only. The
  deployer/authorizer key and A/B/C keys were used locally and never committed.
- **Trust model:** `owner` is a fully trusted admin: it can change the policy (allowlist, limits,
  `voucherRequired`, `authorizer`, operator) and can exit and sweep the `SponsorRegistry` vault.
  `operator` can pause, grant/top-up/revoke budgets, and can spend the vault through budgets when
  `voucherRequired` is false or the operator also controls the authorizer. `authorizer` signs
  vouchers and cannot move funds. The owner cannot bypass the per-call
  checks without an on-chain configuration change, but a compromised owner or operator key means full
  compromise of the policy and funds — use a multisig/timelock and split roles in production.
- **Authorizer must be an EOA.** Voucher signatures are verified with `ecrecover` (no EIP-1271).
- **Ownership handover:** `transferOwnership` moves `operator` with ownership when it is still the
  old owner (the default), but `authorizer` is an independent role and is **not** moved; call
  `setAuthorizer(...)` after handover to revoke the old authorizer's voucher-signing power.
- **Vault exit:** `requestVaultExit()` sets `paused = true` in the same call, so sponsorship stops
  in-contract while the registry withdrawal delay is pending.
- **Protocol preconditions:** the node / `SponsorRegistry` enforce the payer's water level, gas-price
  cap and pending-withdrawal exclusion at admission. `willPay` does not re-read the registry, keeping
  its read/write set small and parallel.
- **Static analysis:** `forge lint` reports one `arbitrary-send-eth` warning on the owner-only
  `sweep()` helper (it sends the contract's own balance to an owner-chosen address). This is
  intentional and guarded by `onlyOwner`; the deployed source is frozen to match the on-chain
  bytecode, so the warning is documented rather than suppressed.
- **No upgradeability / no delegatecall / no external calls in `willPay`**.
- **Not audited.** Written for the Pharos Build Gasless developer challenge; review before mainnet use.
- **Voucher expiry / revocation:** vouchers have no timestamp (deterministic `willPay` must not read
  `block.timestamp`). Exhausting a budget only pauses an unused voucher — it becomes usable again after
  a `topUp`. Permanent revocation of all outstanding vouchers is rotating `authorizer`; per-voucher
  cancellation is not supported.
- **No global cap by design:** a shared global counter would serialize every sender's sponsored
  transactions. Use per-sender budgets (as here) or, if a global limit is unavoidable, shard it into
  buckets keyed by sender (see `DESIGN.md`).

## Tests

`forge test -vv` → **68 passed, 0 failed** (plus `npm run test:js` → **3 passed**):

- 51 unit/fuzz tests (256 fuzz runs each), including the `vm.record()` parallel-write-set proof
  asserting the exact per-sender slots (`remainingBudgetWei` slot 5, `voucherUsed` slot 7);
- 4 reusability tests (`test/Reusability.t.sol`): a second independent deployment with different
  registry, owner, authorizer, caps, target and selector; replay / cross-sender / cap-change /
  wrong-authorizer paths; a voucher cannot be replayed on another deployment (EIP-712 domain);
- 11 guard tests (`test/Guards.t.sol`): zero-address / zero-value constructor and setter reverts,
  the reservation-overflow guard (returns `false`, no revert), a zero-signer voucher, a rejecting
  sweep receiver, a zero top-up, and an empty-vault exit;
- a stateful invariant suite (`test/VoucherQuotaSponsorInvariant.t.sol`, 256 runs × depth 100 =
  25,600 randomized calls, 0 reverts): handler drives `willPay` plus admin `topUp`, `revokeBudget`,
  `setLimits` and `pause`, with 3 invariants — budget accounting `remaining + reserved == ghost
  budget`, used nonces marked on-chain, and `willPay` never reverts — plus a deterministic liveness
  test that both approve and decline branches are reached;
- 3 offline JS tests (`test/js/voucher.test.mjs`) for the shared EIP-712 voucher helper:
  213-byte packing round-trip, signer recovery, and `callDataHash` / domain binding.

Coverage (`forge coverage --report summary --match-path "test/{VoucherQuotaSponsor.t.sol,Guards.t.sol,Reusability.t.sol}"`):
`VoucherQuotaSponsor.sol` **100.00% lines (164/164), 100.00% statements (212/212), 100.00% branches
(47/47), 100.00% functions (22/22)**.

See `DESIGN.md` for the invariant-to-test mapping.
