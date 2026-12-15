# Design notes: VoucherQuotaSponsor

## Goal

A sponsor contract is the on-chain policy that decides whether a Pharos `0x53` sponsored transaction
is paid by the sponsor's locked balance in `SponsorRegistry`. It must be:

1. **Safe.** An untrusted sender cannot spend someone else's quota, redirect the call, change its
   arguments, inflate gas, replay an authorization, or bypass the target/selector allowlist.
2. **Deterministic.** Every node must reach the same decision (no time or block-number/hash reads, no external calls).
3. **Parallel.** Transactions sponsored by the same payer must not serialize on a shared storage slot.
4. **Reusable.** An owner/operator can configure targets, caps, budgets, and rotate the authorizer.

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
7. `0 < maxFeePerGas <= maxFeePerGasCap`
8. `effectivePriorityFeePerGas <= maxFeePerGas`
9. `maxFeePerGas <= type(uint256).max / gasLimit` (reservation cannot overflow; returns `false`
   instead of reverting even under an extreme owner-configured cap)
10. if `voucherRequired`: fixed 213-byte `payerData` parses, low-s signature recovers `authorizer`,
    voucher `sender/target/selector` equal the context, `keccak256(callData) == voucher.callDataHash`,
    `ctx.gasLimit <= voucher.maxGasLimit`, `ctx.maxFeePerGas <= voucher.maxFeePerGas`,
    `!voucherUsed[sender][nonce]`
11. `remainingBudgetWei[sender] >= gasLimit * maxFeePerGas`
12. write `remainingBudgetWei[sender] -= reserve`, `voucherUsed[sender][nonce] = true`, emit
    `Sponsored`, return `true`.

### Why this order

- Identity first: a wrong `msg.sender` can never touch another sender's budget or nonce.
- Configuration and context checks before state: declines are cheap and side-effect free.
- Exact-calldata check before the nonce/budget checks: a voucher signed for `run(1)` cannot be used
  for `run(0)` even though the 4-byte selector matches.
- Budget check before writes: a failed budget check leaves no state change (and the frame would
  roll back anyway on `false`).
- Voucher nonce is marked only on the approval path.

## Threat model

| Threat | Mitigation | Test |
|---|---|---|
| **Impersonation.** C describes A in `ctx.sender` or reuses A's voucher | `ctx.sender == msg.sender`; voucher `sender` must equal `ctx.sender`; nonce keyed by `msg.sender`; live C-spoof uses a C wallet that **has** a budget, so the decline cannot be blamed on an empty budget | `test_Decline_SenderMismatch`, `test_Voucher_CrossSenderDeclined`, live C-spoof tx |
| **Call tampering.** Target/selector/value changed | target+selector allowlist, `value == 0`, single call, `data.length >= 4` | `test_Decline_WrongTarget`, `test_Decline_SelectorNotAllowed`, `test_Decline_NonZeroValue`, `test_Decline_MultipleCalls`, `test_Decline_ShortCalldata`, `test_Decline_ZeroCalls` |
| **Argument tampering.** Same selector, different calldata (for example `run(0)` instead of `run(1)`) | voucher commits to `keccak256(callData)` (`callDataHash`) | `test_Voucher_WrongCalldataDeclined`, decision-matrix rows `A-run0-with-run1-voucher` / `A-wrong-calldata-same-selector` |
| **Gas griefing.** Huge `gasLimit` locks budget | `maxGasLimitPerTx` cap and `gasLimit > 0`; reservation is exactly `gasLimit * maxFeePerGas` | `test_Decline_GasLimitTooHigh`, `test_Decline_GasLimitZero`, `test_Voucher_GasExceedsVoucherMaxDeclined`, `test_Approve_ExactCaps` |
| **Fee griefing.** Huge `maxFeePerGas` | policy cap + voucher cap + registry cap (`setVaultMaxGasPrice`); zero fee rejected; `effectivePriorityFeePerGas <= maxFeePerGas` | `test_Decline_MaxFeeTooHigh`, `test_Decline_ZeroMaxFee`, `test_Voucher_FeeExceedsVoucherMaxDeclined`, `test_Decline_EffectivePriorityFeeTooHigh` |
| **Replay.** Same voucher twice | `voucherUsed[sender][nonce]` | `test_Voucher_ReplayDeclined`, live A-replay tx |
| **Cross-contract replay.** A voucher signed for one deployment used on another | EIP-712 domain separator binds `chainId` + `verifyingContract` | `test_VoucherCannotBeReplayedOnAnotherDeployment`, `test_DomainSeparatorsDifferAcrossDeployments` |
| **Cross-sender nonce collision.** A and B both use nonce 7 | nonce map is keyed by `(sender, nonce)` | `test_Voucher_SameNonceDifferentSenders` |
| **Voucher tampering.** Change target/selector/caps/calldata after signing | EIP-712 struct hash covers all fields; signature verified with `ecrecover`; low-s enforced | `test_Voucher_TamperedTargetDeclined`, `_TamperedSelectorDeclined`, `_WrongSignerDeclined`, `_HighSRejected`, `_WrongCalldataDeclined` |
| **Malformed `payerData`.** ABI-decode revert would be noisy | fixed 213-byte layout parsed with length check + assembly; any malformed input returns `false` | `test_Voucher_MalformedPayerDataDeclined`, `testFuzz_MalformedPayerDataNeverReverts` |
| **Budget drain.** Repeated grants reset spent quota | `grantBudget` is one-time per account and rejects zero; `topUp` is idempotent per `batchId` and rejects zero | `test_GrantBudget_IsOneTime`, `test_GrantBudget_ZeroReverts`, `test_TopUp_ZeroReverts`, `test_TopUp_IsIdempotentPerBatch` |
| **Failed budget check burns a voucher** | nonce is only marked after the budget check succeeds | `test_Voucher_InsufficientBudgetDoesNotConsumeNonce` |
| **Shared-slot serialization** | `willPay` writes only sender-keyed slots | `test_ParallelWriteSetsAreDisjoint` (`vm.record`/`vm.accesses`, exact slot assertions) |
| **Nondeterminism** | no `block.timestamp`/`block.number`/`blockhash`, no external calls; `block.chainid` and `ecrecover` only | code review; `DOMAIN_SEPARATOR` cached at deploy |
| **Unauthorized admin** | `onlyOwner` / `onlyOperator`; pause by operator, unpause only by owner; ownership transfer moves a default operator | `test_Admin_OnlyOwner`, `test_Pause_OperatorCanPauseButNotUnpause`, `test_Operator_Rights`, `test_TransferOwnership_MovesOperatorAndRevokesOldOwner` |
| **Authorizer rotation** | old vouchers fail once `authorizer` changes | `test_AuthorizerRotation_OldVoucherInvalid` |
| **Direct `willPay` calls** | a direct caller has `msg.sender == ctx.sender`; it can only spend its own budget and its own voucher nonce. Unit tests call `willPay` directly via `vm.prank(sender)`, which is the same `msg.sender` relationship the node creates | `test_DirectMode_ApproveAndReserve`, `test_Decline_SenderMismatch` |

## Parallelism analysis

Pharos schedules transactions by the read/write sets of touched contracts and storage slots.
`willPay` touches:

- **Reads (no conflict):** `paused`, `voucherRequired`, `maxGasLimitPerTx`, `maxFeePerGasCap`,
  `allowedSelectorFor[target][selector]`, `authorizer` (via `DOMAIN_SEPARATOR` / signature check),
  and the sender's own `remainingBudgetWei` / `voucherUsed`.
- **Writes (sender-scoped):** `remainingBudgetWei[msg.sender]` (slot 5) and, in voucher mode,
  `voucherUsed[msg.sender][voucherNonce]` (slot 7). Direct mode writes only the budget slot.

Two transactions from different senders write different mapping slots, so they do not conflict.
The same sender's transactions are already ordered by nonce. `test_ParallelWriteSetsAreDisjoint`
records a voucher-mode call from A and from B, asserts exactly two writes each, and asserts the
recorded slots equal `keccak256(abi.encode(sender, 5))` and
`keccak256(abi.encode(nonce, keccak256(abi.encode(sender, 7))))`. The two senders' write sets have
an empty intersection.

A global counter (for example `totalSponsored++`) or a shared `lastSponsoredBlock` would force serial
execution of every sponsored transaction. This policy deliberately has none. If a global cap is
required, shard it: `buckets[uint256(uint160(sender)) % N] += 1` (N buckets, summed off-chain).

## Voucher design

- **Domain:** `name = "VoucherQuotaSponsor"`, `version = "1"`, `chainId`, `verifyingContract`.
  `DOMAIN_SEPARATOR` is computed once in the constructor and stored `immutable`.
- **Struct:** `Voucher(address sender, address target, bytes4 selector, uint64 maxGasLimit,
  uint256 maxFeePerGas, uint256 nonce, bytes32 callDataHash)` where
  `callDataHash = keccak256(callData)`.
- **Packing:** fixed 213 bytes, big-endian, parsed with `calldataload` at fixed offsets. Fixed
  length avoids ABI-decoder reverts on attacker-controlled `payerData` and keeps `willPay` gas low.
- **Signature:** 65-byte `r || s || v`, `v ∈ {27, 28}`, low-s enforced (EIP-2). Wrong signer or
  zero recovery returns `false`.
- **Why a voucher at all:** budgets answer "how much can this sender spend?"; vouchers answer
  "did an off-chain authorizer approve this exact calldata right now?". The authorizer can be an app
  backend or a signer service; rotating `authorizer` revokes all outstanding vouchers.
- **No expiry timestamp:** `willPay` must stay deterministic and not read `block.timestamp`.
  Nonce single-use plus authorizer rotation cover revocation. Exhausting a budget only pauses an
  unused voucher; it becomes usable again after a `topUp`. Per-voucher cancellation is not supported.
- **Authorizer must be an EOA:** signatures are verified with `ecrecover`; there is no EIP-1271 path.

## Admin and trust assumptions

- `owner` (deployer): fully trusted admin. Configures targets/selectors, limits, voucher mode,
  authorizer, operator; sets the registry gas-price cap; locks/exits the vault; sweeps. A compromised
  owner key can reconfigure the policy and withdraw the vault.
- `operator` (defaults to owner): pause, grant one-time budgets, top up with batch ids, revoke.
  It can spend the vault through budgets when `voucherRequired` is false or the operator also
  controls the authorizer; with a separate authorizer, a valid voucher is still required.
  `transferOwnership` moves `operator` with ownership when
  `operator` is still the old owner (the default), so the old owner keeps no operator powers.
- `authorizer` (defaults to deployer in the live demo): signs EIP-712 vouchers. It cannot move
  funds or change policy. It must be an EOA (signatures are verified with `ecrecover`, no EIP-1271).
- **Ownership handover:** `transferOwnership` moves `operator` with ownership when `operator` is
  still the old owner (the default). It does **not** move `authorizer`; the new owner must call
  `setAuthorizer(...)` to revoke the old authorizer's voucher-signing power (covered by
  `test_TransferOwnership_AuthorizerMustBeRotated`).
- The owner cannot bypass the per-call checks **without an on-chain configuration change**; it can
  pause or change configuration for future transactions. Production deployments should use a
  multisig/timelock and split owner/operator/authorizer keys.
- **Protocol preconditions:** the node / `SponsorRegistry` enforce the payer's water level,
  gas-price cap and pending-withdrawal exclusion at admission. `willPay` does not re-read the
  registry, keeping its read/write set small and parallel. `requestVaultExit()` also sets
  `paused = true` so the contract itself stops approving during an exit.

## Limitations / future work

- No global cap by design (parallelism); add sender-sharded buckets if needed.
- No upgradeability (immutable policy). Deploy a new contract and migrate budgets if the policy
  changes.
- Vouchers have no on-chain expiry (see above); per-voucher cancellation is not supported.
- `topUp` accepts one account per batch id; a multi-account batch would need an array variant.
- `topUp` and `revokeBudget` also set `granted`; once set, `grantBudget` is a no-op (use `topUp`
  with a new batch id to add budget). `topUp` rejects a zero amount.
- The contract is not audited; it was written for the Pharos Build Gasless developer challenge.

## Test map

`forge test -vv` runs 68 tests (51 unit/fuzz + 4 reusability + 11 guards + a stateful invariant suite),
plus 3 offline JS tests (`npm run test:js`):

- **Direct mode:** `test_DirectMode_ApproveAndReserve`, `test_DirectMode_IgnoresMalformedPayerData`
- **Declines:** `test_Decline_SenderMismatch`, `_WrongTarget`, `_SelectorNotAllowed`, `_NonZeroValue`,
  `_ShortCalldata`, `_GasLimitTooHigh`, `_MaxFeeTooHigh`, `_ZeroMaxFee`, `_InsufficientBudget`, `_Paused`,
  `_MultipleCalls`, `_WrongChainId`, `_GasLimitZero`, `_ZeroCalls`, `_EffectivePriorityFeeTooHigh`
- **Vouchers:** `test_Voucher_Approve`, `_ReplayDeclined`, `_CrossSenderDeclined`, `_WrongSignerDeclined`,
  `_TamperedTargetDeclined`, `_TamperedSelectorDeclined`, `_GasExceedsVoucherMaxDeclined`,
  `_FeeExceedsVoucherMaxDeclined`, `_MalformedPayerDataDeclined`, `_HighSRejected`, `_NonceZeroWorks`,
  `_SameNonceDifferentSenders`, `_WrongCalldataDeclined`, `_InsufficientBudgetDoesNotConsumeNonce`,
  `test_Approve_ExactCaps`, `test_Approve_FourByteCalldata`, `test_AuthorizerRotation_OldVoucherInvalid`
- **Events:** `test_Event_SponsoredFields`, `test_Event_NoEventOnDecline`
- **Fuzz:** `testFuzz_MalformedPayerDataNeverReverts`, `testFuzz_DeclineNeverMovesBudget`
- **Reusability (`test/Reusability.t.sol`):** a second, fully independent deployment (different
  registry, owner, authorizer, caps `50k gas / 3 gwei`, target and selector):
  `test_DomainSeparatorsDifferAcrossDeployments`, `test_SecondDeployment_DifferentConfigAndAuthorizer`,
  `test_VoucherCannotBeReplayedOnAnotherDeployment`, `test_VoucherForOneDeploymentRejectedOnTheOther`
- **Guards (`test/Guards.t.sol`):** `test_Constructor_RevertsOnZeroAddresses`,
  `test_Constructor_RevertsOnZeroLimits`, `test_SetTargetSelector_RevertsOnZeroInputs`,
  `test_SetLimits_RevertsOnZero`, `test_SetAuthorizerAndOperator_RevertOnZero`,
  `test_BudgetFunctions_RevertOnZeroAddress`, `test_TopUp_ZeroReverts`,
  `test_Sweep_RevertsOnZeroAndRejectingReceiver`,
  `test_WillPay_OverflowGuardReturnsFalse`, `test_Voucher_ZeroSignerDeclined`,
  `test_RequestVaultExit_WithNothingLockedReverts`
- **Stateful invariants (`test/VoucherQuotaSponsorInvariant.t.sol`, 256 runs × depth 100 = 25,600
  randomized calls, 0 reverts):** the handler drives `willPay` plus admin `topUp` (idempotent batch
  ids), `revokeBudget`, `setLimits` and `pause`; `invariant_BudgetAccountingMatchesGhost` asserts for
  every sender `remainingBudgetWei + reservedTotal == ghostBudget` across all transitions,
  `invariant_UsedNoncesAreMarkedOnChain`, `invariant_WillPayNeverReverts`; plus the deterministic
  liveness test `test_HandlerExercisesBothBranches` (both approve and decline are reached)
- **Parallelism:** `test_ParallelWriteSetsAreDisjoint` records storage accesses with `vm.record()`
  and asserts the write set is exactly `remainingBudgetWei[sender]` (slot 5) and
  `voucherUsed[sender][nonce]` (slot 7) for each sender, with empty intersection across senders
- **Admin / registry:** `test_Admin_OnlyOwner`, `test_Pause_OperatorCanPauseButNotUnpause`,
  `test_Operator_Rights`, `test_GrantBudget_IsOneTime`, `test_GrantBudget_ZeroReverts`,
  `test_TopUp_IsIdempotentPerBatch`, `test_TransferOwnership_MovesOperatorAndRevokesOldOwner`,
  `test_TransferOwnership_AuthorizerMustBeRotated`, `test_TransferOwnership_ZeroReverts`,
  `test_Registry_FundAndLockAndCap`, `test_Registry_ExitFlow`, `test_Sweep_OnlyOwner`
- **JS tests (`test/js/voucher.test.mjs`, `npm run test:js`):** 213-byte `payerData` round-trip,
  EIP-712 signer recovery, `callDataHash` / domain binding, malformed-input rejection

Coverage over `VoucherQuotaSponsor.t.sol` + `Guards.t.sol` + `Reusability.t.sol`:
`VoucherQuotaSponsor.sol` **100.00% lines (164/164), 100.00% statements (212/212), 100.00% branches
(47/47), 100.00% functions (22/22)**.

## Static analysis

`forge lint` reports a single `arbitrary-send-eth` warning on the owner-only `sweep()` helper
(`_sweep` sends the contract's own balance to an owner-chosen address). This is intentional and
guarded by `onlyOwner`; the deployed source is frozen to match the on-chain bytecode, so the
warning is documented rather than suppressed. `forge build` produces no compiler warnings.

## Measured gas

`forge test --gas-report`: `willPay` min `24291`, avg `32671`, median `28950`, max `73582` gas.
Deployment: `1826970` gas; runtime bytecode `7,696` bytes (matches on-chain `eth_getCode`); initcode
`8,673` bytes. Live approved `run(1)` transactions used `71443` (A) and `71455` (B) gas total
(envelope + `willPay` + target).

## Read-only decision matrix

`scripts/decision-matrix.mjs` calls the deployed `willPay` via `eth_call` at a stated block for
14 contexts (fresh voucher, C with A's voucher, replayed nonce, wrong calldata, wrong selector,
non-zero value, gas/fee over caps, gas over voucher max, malformed `payerData`, `run(0)` with a
`run(1)` voucher, `run(0)` with a `run(0)` voucher, effective priority over max fee, zero gas limit)
and writes `evidence/decision-matrix.json`. Each case records the exact input `ctx` alongside the
expected and observed decision, so `scripts/replay-decision-matrix.mjs` can re-execute all 14
recorded `eth_call`s at block `34734349` with no private keys. A further 9 zero-key boundary cases
(same block, same vouchers, including `gasLimit == voucher max` / `max + 1`, `v == 29`,
`s == LOW_S_MAX + 1`, cross-sender, cross-contract and non-allowlisted target) live in
`evidence/decision-matrix-extra.json` and are replayed by the same script (23/23 total). No
transaction is sent; this proves the
deployed bytecode enforces the policy independently of the unit tests. The
`run(0)`-with-`run(0)`-voucher row is approved because the policy cannot know the target will
revert. That is why exact-calldata vouchers and off-chain preflight matter.
`scripts/verify-bytecode.mjs` further checks that the on-chain runtime code equals the local build
output except for the 224 bytes of immutable values (7 ranges), and that the on-chain `registry()`
and `DOMAIN_SEPARATOR()` match
the expected deployment.
