# Design notes — VoucherQuotaSponsor

## Goal

A sponsor contract is the on-chain policy that decides whether a Pharos `0x53` sponsored transaction
is paid by the sponsor's locked balance in `SponsorRegistry`. It must be:

1. **Safe** — an untrusted sender cannot spend someone else's quota, redirect the call, inflate gas,
   replay an authorization, or bypass the target/selector allowlist.
2. **Deterministic** — every node must reach the same decision (no time/block reads, no external calls).
3. **Parallel** — transactions sponsored by the same payer must not serialize on a shared storage slot.
4. **Reusable** — an owner/operator can configure targets, caps, budgets, and rotate the authorizer.

## Protocol context (Atlantic v0.19.0)

- `0x53` envelope: sender signs the transaction; the payer (contract) is named inside the signed
  payload, so it cannot be swapped in transit.
- The node calls `ISponsor.willPay(PaymentContext)` with `msg.sender == ctx.sender` **before** the
  target call. The context carries `chainId, sender, nonce, gasLimit, maxFeePerGas,
  effectivePriorityFeePerGas, calls[], payerData`.
- Canonical `true` (32-byte `0x…01`) keeps `willPay`'s writes and proceeds to the target.
  `false`, revert, out-of-gas or malformed return rolls the `willPay` frame back; the transaction
  is still included (`status = 0x0`) and the **sender** pays gas up to the decline.
- Approved, then target reverts: `willPay`'s writes and events persist; the **payer** pays
  `gasUsed * effectiveGasPrice`; quota is still consumed.
- `SponsorRegistry` settles the actual gas from the payer's locked balance at block end, but the
  policy's own reservation (`gasLimit * maxFeePerGas`) is what `willPay` deducts from the per-sender
  budget. Unused reservation is not refunded inside the policy.

## Policy state and rules

Configuration (read-only inside `willPay`): `registry`, `owner`, `operator`, `authorizer`,
`paused`, `voucherRequired`, `maxGasLimitPerTx`, `maxFeePerGasCap`, `allowedSelectorFor[target][selector]`.

Per-sender state (written inside `willPay`): `remainingBudgetWei[sender]`,
`voucherUsed[sender][nonce]`.

`willPay` order of checks (all declines return `false`):

1. `ctx.sender == msg.sender`
2. `!paused`
3. `ctx.chainId == block.chainid`
4. `ctx.calls.length == 1`, `value == 0`, `data.length >= 4`
5. `allowedSelectorFor[to][selector]`
6. `0 < gasLimit <= maxGasLimitPerTx`
7. `maxFeePerGas <= maxFeePerGasCap`
8. if `voucherRequired`: fixed 181-byte `payerData` parses, low-s signature recovers `authorizer`,
   voucher `sender/target/selector` equal the context, `ctx.gasLimit <= voucher.maxGasLimit`,
   `ctx.maxFeePerGas <= voucher.maxFeePerGas`, `!voucherUsed[sender][nonce]`
9. `remainingBudgetWei[sender] >= gasLimit * maxFeePerGas`
10. write `remainingBudgetWei[sender] -= reserve`, `voucherUsed[sender][nonce] = true`, emit
    `Sponsored`, return `true`.

### Why this order

- Identity first: a wrong `msg.sender` can never touch another sender's budget or nonce.
- Configuration checks before state: declines are cheap and side-effect free.
- Budget check before writes: a failed budget check leaves no state change (and the frame would
  roll back anyway on `false`).
- Voucher nonce is marked only on the approval path.

## Threat model

| Threat | Mitigation | Test |
|---|---|---|
| **Impersonation** — C describes A in `ctx.sender` or reuses A's voucher | `ctx.sender == msg.sender`; voucher `sender` must equal `ctx.sender`; nonce keyed by `msg.sender` | `test_Decline_SenderMismatch`, `test_Voucher_CrossSenderDeclined`, live C-spoof tx |
| **Call tampering** — target/selector/value changed | target+selector allowlist, `value == 0`, single call, `data.length >= 4` | `test_Decline_WrongTarget`, `test_Decline_SelectorNotAllowed`, `test_Decline_NonZeroValue`, `test_Decline_MultipleCalls`, `test_Decline_ShortCalldata` |
| **Gas griefing** — huge `gasLimit` locks budget | `maxGasLimitPerTx` cap and `gasLimit > 0`; reservation is exactly `gasLimit * maxFeePerGas` | `test_Decline_GasLimitTooHigh`, `test_Voucher_GasExceedsVoucherMaxDeclined` |
| **Fee griefing** — huge `maxFeePerGas` | policy cap + voucher cap + registry cap (`setVaultMaxGasPrice`) | `test_Decline_MaxFeeTooHigh`, `test_Voucher_FeeExceedsVoucherMaxDeclined` |
| **Replay** — same voucher twice | `voucherUsed[sender][nonce]` | `test_Voucher_ReplayDeclined`, live A-replay tx |
| **Voucher tampering** — change target/selector/caps after signing | EIP-712 struct hash covers all fields; signature verified with `ecrecover`; low-s enforced | `test_Voucher_TamperedTargetDeclined`, `test_Voucher_TamperedSelectorDeclined`, `test_Voucher_WrongSignerDeclined`, `test_Voucher_HighSRejected` |
| **Malformed `payerData`** — ABI-decode revert would be noisy | fixed 181-byte layout parsed with length check + assembly; any malformed input returns `false` | `test_Voucher_MalformedPayerDataDeclined`, `testFuzz_MalformedPayerDataNeverReverts` |
| **Budget drain** — repeated grants reset spent quota | `grantBudget` is one-time per account (`granted`); `topUp` idempotent per `batchId` | `test_GrantBudget_IsOneTime`, `test_TopUp_IsIdempotentPerBatch` |
| **Shared-slot serialization** | `willPay` writes only sender-keyed slots | `test_ParallelWriteSetsAreDisjoint` (`vm.record`/`vm.accesses`) |
| **Nondeterminism** | no `block.timestamp`/`block.number`/`blockhash`, no external calls; `block.chainid` and `ecrecover` only | code review; `DOMAIN_SEPARATOR` cached at deploy |
| **Unauthorized admin** | `onlyOwner` / `onlyOperator`; pause by operator, unpause only by owner | `test_Admin_OnlyOwner` |
| **Direct `willPay` calls** | A direct caller has `msg.sender == ctx.sender`; it can only spend its own budget and its own voucher nonce | design + `test_Decline_SenderMismatch` |

## Parallelism analysis

Pharos schedules transactions by the read/write sets of touched contracts and storage slots.
`willPay` touches:

- **Reads (no conflict):** `paused`, `voucherRequired`, `maxGasLimitPerTx`, `maxFeePerGasCap`,
  `allowedSelectorFor[target][selector]`, `authorizer` (via `DOMAIN_SEPARATOR` / signature check),
  and the sender's own `remainingBudgetWei` / `voucherUsed`.
- **Writes (sender-scoped):** `remainingBudgetWei[msg.sender]`,
  `voucherUsed[msg.sender][voucherNonce]`.

Two transactions from different senders write different mapping slots, so they do not conflict.
The same sender's transactions are already ordered by nonce. This is proven by
`test_ParallelWriteSetsAreDisjoint`: recording a call from A and a call from B yields exactly two
writes each, and the two sets have empty intersection.

A global counter (e.g. `totalSponsored++`) or a shared `lastSponsoredBlock` would force serial
execution of every sponsored transaction. This policy deliberately has none. If a global cap is
required, shard it: `buckets[uint256(uint160(sender)) % N] += 1` (N buckets, summed off-chain).

## Voucher design

- **Domain:** `name = "VoucherQuotaSponsor"`, `version = "1"`, `chainId`, `verifyingContract`.
  `DOMAIN_SEPARATOR` is computed once in the constructor and stored `immutable`.
- **Struct:** `Voucher(address sender, address target, bytes4 selector, uint64 maxGasLimit,
  uint256 maxFeePerGas, uint256 nonce)`.
- **Packing:** fixed 181 bytes, big-endian, parsed with `calldataload` at fixed offsets. Fixed
  length avoids ABI-decoder reverts on attacker-controlled `payerData` and keeps `willPay` gas low.
- **Signature:** 65-byte `r || s || v`, `v ∈ {27, 28}`, low-s enforced (EIP-2). Wrong signer or
  zero recovery returns `false`.
- **Why a voucher at all:** budgets answer "how much can this sender spend?"; vouchers answer
  "did an off-chain authorizer approve this exact call right now?". The authorizer can be an app
  backend or a signer service; rotating `authorizer` revokes all outstanding vouchers.
- **No expiry timestamp:** `willPay` must stay deterministic and not read `block.timestamp`.
  Nonce single-use plus authorizer rotation cover revocation.

## Admin and trust assumptions

- `owner` (deployer): configure targets/selectors, limits, voucher mode, authorizer, operator;
  set the registry gas-price cap; lock/exit the vault; sweep.
- `operator` (defaults to owner): pause, grant one-time budgets, top up with batch ids, revoke.
- `authorizer` (defaults to deployer in the live demo): signs EIP-712 vouchers. It cannot move
  funds or change policy.
- The owner **cannot** bypass the per-call checks for an already configured policy; it can only
  pause or change configuration for future transactions.

## Limitations / future work

- No global cap by design (parallelism); add sender-sharded buckets if needed.
- No upgradeability (immutable policy) — deploy a new contract and migrate budgets if the policy
  changes.
- Vouchers have no on-chain expiry (see above).
- The contract is not audited; it was written for the Pharos Build Gasless developer challenge.
- `topUp` accepts one account per batch id; a multi-account batch would need an array variant.

## Test map

`forge test -vv` — 28 tests:

- **Direct mode:** `test_DirectMode_ApproveAndReserve`
- **Declines:** `test_Decline_SenderMismatch`, `_WrongTarget`, `_SelectorNotAllowed`, `_NonZeroValue`,
  `_ShortCalldata`, `_GasLimitTooHigh`, `_MaxFeeTooHigh`, `_InsufficientBudget`, `_Paused`, `_MultipleCalls`
- **Vouchers:** `test_Voucher_Approve`, `_ReplayDeclined`, `_CrossSenderDeclined`, `_WrongSignerDeclined`,
  `_TamperedTargetDeclined`, `_TamperedSelectorDeclined`, `_GasExceedsVoucherMaxDeclined`,
  `_FeeExceedsVoucherMaxDeclined`, `_MalformedPayerDataDeclined`, `_HighSRejected`
- **Fuzz:** `testFuzz_MalformedPayerDataNeverReverts`, `testFuzz_DeclineNeverMovesBudget`
- **Parallelism:** `test_ParallelWriteSetsAreDisjoint`
- **Admin / registry:** `test_Admin_OnlyOwner`, `test_GrantBudget_IsOneTime`,
  `test_TopUp_IsIdempotentPerBatch`, `test_Registry_FundAndLockAndCap`
