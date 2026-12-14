# VoucherQuotaSponsor

A reusable **Track 1** sponsor policy contract for **Pharos Atlantic Testnet** native sponsored
transactions (type `0x53`, Atlantic v0.19.0, chain ID `688689`).

It implements `ISponsor.willPay(PaymentContext)` (selector `0x1e0cf379`) with target/selector
allowlists, per-call gas and fee caps, per-sender quotas, and **EIP-712 vouchers carried in
`payerData`**. Every write on the sponsorship path is keyed by `msg.sender`, so transactions from
different senders never touch a shared storage slot and stay parallel.

- **Contract (deployed):** [`0x0B745CC07bD5837f2Aec5564Dd0EC2eA8F19D6F2`](https://atlantic.pharosscan.xyz/address/0x0B745CC07bD5837f2Aec5564Dd0EC2eA8F19D6F2)
- **Deploy tx:** [`0x947ff0f8…8233`](https://atlantic.pharosscan.xyz/tx/0x947ff0f89a4f05c23eae33170a608bbcb576a00b4473a73dd11361fbeb798233) (block `34653259`)
- **Explorer:** https://atlantic.pharosscan.xyz
- **License:** Apache-2.0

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
| 8 | valid EIP-712 voucher in `payerData` (when `voucherRequired`) | Binds this exact sender, target, selector, gas/fee caps and a single-use nonce to an off-chain `authorizer` signature. |
| 9 | `remainingBudgetWei[msg.sender] >= gasLimit * maxFeePerGas` | Per-sender budget; reserved upfront. |

Declines **return `false`** (never revert), so `eth_call` previews see a clean decision. Malformed
`payerData` also returns `false` — fuzz-tested with arbitrary bytes.

### Quota accounting

Approval reserves `gasLimit * maxFeePerGas` from `remainingBudgetWei[sender]`. There is no refund of
unused reservation inside `willPay` (the protocol settles `gasUsed * effectiveGasPrice` from the
sponsor's `SponsorRegistry` balance). Approved calls whose target later reverts still consume quota —
that is the protocol rule, demonstrated on-chain by the official ChallengeSponsor exercise 02 below.

### Parallel-execution safety

`willPay` writes exactly two per-sender slots:

- `remainingBudgetWei[msg.sender]`
- `voucherUsed[msg.sender][voucherNonce]`

Configuration is read-only during `willPay`. No global counter, no `lastSponsoredBlock`, no shared
slot. `test/VoucherQuotaSponsor.t.sol::test_ParallelWriteSetsAreDisjoint` records storage accesses
with `vm.record()` / `vm.accesses()` and asserts that Account A's and Account B's write sets are
disjoint (exactly two writes each).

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
Voucher(address sender,address target,bytes4 selector,uint64 maxGasLimit,uint256 maxFeePerGas,uint256 nonce)
```

`payerData` is a fixed **181-byte** packed payload (no ABI padding):

| Offset | Size | Field |
|---|---|---|
| 0 | 20 | `address sender` |
| 20 | 20 | `address target` |
| 40 | 4 | `bytes4 selector` |
| 44 | 8 | `uint64 maxGasLimit` |
| 52 | 32 | `uint256 maxFeePerGas` |
| 84 | 32 | `uint256 nonce` |
| 116 | 32 | `bytes32 r` |
| 148 | 32 | `bytes32 s` |
| 180 | 1 | `uint8 v` (27/28, EIP-2 low-s enforced) |

The contract requires the voucher's `sender`, `target`, `selector` to match the context, and
`ctx.gasLimit <= voucher.maxGasLimit`, `ctx.maxFeePerGas <= voucher.maxFeePerGas`. Each
`sender` + `nonce` pair can be consumed once.

Issue a voucher offline:

```bash
node scripts/issue-voucher.mjs \
  --sender 0x... --target 0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983 \
  --selector 0xa444f5e9 --max-gas 150000 --max-fee-gwei 10 --nonce 1
```

---

## Repository layout

```
src/VoucherQuotaSponsor.sol        # policy contract (ISponsor implementation)
src/interfaces/ISponsor.sol        # official 8-field PaymentContext + registry ABI
test/VoucherQuotaSponsor.t.sol     # 28 Foundry tests (unit, fuzz, parallel-write proof)
test/mocks/MockSponsorRegistry.sol
scripts/deploy.mjs                 # deploy to Atlantic
scripts/configure.mjs              # allowlist + gas cap + lock 300 PHRS + grant A budget
scripts/live-demo.mjs              # 3 live 0x53 cases against the deployed sponsor
scripts/verify-evidence.mjs        # read-only re-verification of the recorded txs
scripts/issue-voucher.mjs          # offline EIP-712 voucher issuer
scripts/lib/sponsored_tx.js        # 0x53 RLP encoder (vendored from official starter kit, Apache-2.0)
evidence/live-sponsor-evidence.json
evidence/official-challenge/       # ChallengeSponsor boundary evidence (challenge 01/02 + B control)
deployments/atlantic.json          # deploy record
deployments/atlantic-config.json   # configuration txs and state
SUBMISSION_PROOF.md                # evidence + fee attribution
DESIGN.md                          # threat model, invariants, design notes
```

---

## Quickstart

Requirements: Node >= 18.18, [Foundry](https://book.getfoundry.sh/) (`forge`), an Atlantic `.env`.

```bash
cp .env.example .env        # fill PRIVATE_KEY_DEPLOYER / _A / _B / _C; NEVER commit .env
npm install
forge test -vv              # 28 tests
npm run deploy              # writes deployments/atlantic.json
npm run configure           # allowlist, cap, lock 300 PHRS, grant A 0.005 PHRS
npm run demo                # live 0x53: A valid / C spoof / A replay
node scripts/verify-evidence.mjs
```

---

## Live on-chain evidence (our sponsor, Atlantic `688689`)

Deployed at `0x0B745CC07bD5837f2Aec5564Dd0EC2eA8F19D6F2`; policy configured with
`maxGasLimitPerTx = 200000`, `maxFeePerGasCap = 10 gwei`, ReferenceApp `run(uint256)`
(`0xa444f5e9`) allowlisted, `300 PHRS` locked in `SponsorRegistry`, Account A granted
`0.005 PHRS` budget. One EIP-712 voucher (sender A, nonce 1) was issued and used three times:

| Case | Tx | Block | Status | Who paid gas | Effect |
|---|---|---|---|---|---|
| **A + valid voucher** | [`0x6f487c2e…fb2bb`](https://atlantic.pharosscan.xyz/tx/0x6f487c2e32188ee733105fcefadafca21b00292d572404f9d4269fb5b10fb2bb) | `34653342` | `0x1` | **Sponsor** (`0.000070288 PHRS` from locked vault) | `Sponsored` event: `reservedWei = 0.001 PHRS`, `remainingWei = 0.004 PHRS`; sender A balance delta `0`; `voucherUsed[A][1] = true` |
| **C + A's voucher** (spoof) | [`0xc288ea55…866e`](https://atlantic.pharosscan.xyz/tx/0xc288ea55c7f9fec56fd09a47ce4fe7a3ce0e2a8a63cb0e1a671aa76c2229866e) | `34653354` | `0x0` | **C** (`0.000037562 PHRS`) | declined (`v.sender != ctx.sender`), no `Sponsored` log, A quota unchanged |
| **A + replayed voucher** | [`0xbf3854c9…c9ca`](https://atlantic.pharosscan.xyz/tx/0xbf3854c9bad89203093f1c169a9f3a99f3a6f72ff4c90e19f7be8d9f0896c9ca) | `34653370` | `0x0` | **A** (`0.000040408 PHRS`) | declined (`voucherUsed[A][1]`), no `Sponsored` log, quota unchanged at `0.004 PHRS` |

Configuration transactions: deploy `0x947ff0f8…` (block `34653259`), allowlist
`0xe9472c21…` (block `34653287`), gas cap `0x16db0cc7…` (block `34653296`), lock `300 PHRS`
`0xae2b0c28…` (block `34653304`), grant A `0x610228a4…` (block `34653314`). Full records:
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

---

## Security notes

- **No private keys in this repository.** `.env` is gitignored; `.env.example` lists variable names only.
  The deployer/authorizer key and A/B/C keys were used locally and never committed.
- **Trust model:** `owner` controls policy config and vault funding; `operator` can pause, grant/top-up
  and revoke budgets; `authorizer` signs vouchers. The authorizer cannot move funds; the owner cannot
  bypass the per-call rules in `willPay` (it can only pause or change config for future transactions).
- **No upgradeability / no delegatecall / no external calls in `willPay`**.
- **Not audited.** Written for the Pharos Build Gasless developer challenge; review before mainnet use.
- **Voucher expiry:** vouchers do not carry a timestamp (deterministic `willPay` must not read
  `block.timestamp`). Revocation is by rotating `authorizer` or exhausting the per-sender budget.
- **No global cap by design:** a shared global counter would serialize every sender's sponsored
  transactions. Use per-sender budgets (as here) or, if a global limit is unavoidable, shard it into
  buckets keyed by sender (see `DESIGN.md`).

## Tests

`forge test -vv` → **28 passed, 0 failed** (unit, fuzz with 256 runs each, and the `vm.record()`
parallel-write-set proof). See `DESIGN.md` for the invariant-to-test mapping.
