# Submission Proof — VoucherQuotaSponsor (Track 1)

- **Track:** Track 1 — Custom `willPay` Policy Contract
- **Network:** Pharos Atlantic Testnet, Chain ID `688689` (native gas token PHRS)
- **Sponsor contract:** `0x0B745CC07bD5837f2Aec5564Dd0EC2eA8F19D6F2`
- **Deploy tx:** `0x947ff0f89a4f05c23eae33170a608bbcb576a00b4473a73dd11361fbeb798233` (block `34653259`)
- **SponsorRegistry:** `0x6971878d08a820dcd2ac83a879752788ade4f6c5`
- **ReferenceApp:** `0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983` (`run(uint256)`, selector `0xa444f5e9`)
- **Authorizer / owner / deployer:** `0x589CE3e4D91Cdfc0efe4d44130879B001E9c4F57`
- **Account A (sender):** `0x38B0bEcF230C9Aa9Cbef309d8C79e07d4bB6aA7c`
- **Account B (control):** `0xF61e5eE1b7D09ad704708CfadBEf150711C3d756`
- **Account C (zero quota):** `0x94C89265D7f3dc92205c23C523104d303f5D2832`
- **Explorer:** https://atlantic.pharosscan.xyz

All transactions below are confirmed on-chain. No private keys, seed phrases or `.env` files are
included in this repository.

---

## 1. Policy configuration (our sponsor)

| Step | Tx | Block | State after |
|---|---|---|---|
| Deploy (`registry`, owner, authorizer, maxGas `200000`, maxFee `10 gwei`) | `0x947ff0f8…8233` | `34653259` | `paused=false`, `voucherRequired=true` |
| `setTargetSelector(ReferenceApp, 0xa444f5e9, true)` | `0xe9472c21…24cc` | `34653287` | only `run(uint256)` on ReferenceApp allowed |
| `setVaultMaxGasPrice(10 gwei)` | `0x16db0cc7…124b` | `34653296` | registry cap = `10 gwei` |
| `fundAndLock(300 PHRS)` | `0xae2b0c28…dcfa` | `34653304` | `lockedBalanceOf(sponsor) = 300 PHRS` (water level at 10 gwei ≈ 200) |
| `grantBudget(A, 0.005 PHRS)` | `0x610228a4…4912` | `34653314` | A budget = `0.005 PHRS` |

Records: `deployments/atlantic.json`, `deployments/atlantic-config.json`.

## 2. Live boundary evidence against our own sponsor

One EIP-712 voucher was issued by the authorizer for Account A:

```
Voucher(sender=0x38B0…aA7c, target=ReferenceApp, selector=0xa444f5e9,
        maxGasLimit=150000, maxFeePerGas=10 gwei, nonce=1)
payerData length = 181 bytes (r||s||v signature appended)
```

Each transaction used `gasLimit = 100000`, `maxFeePerGas = 10 gwei`, `value = 0`, target
`ReferenceApp.run(1)`, `payer = 0x0B74…D6F2`. Reservation = `100000 × 10 gwei = 0.001 PHRS`.

| Case | Tx | Block | Status | Gas used | Fee bearer | Quota / balance evidence |
|---|---|---|---|---|---|---|
| **A + valid voucher** | [`0x6f487c2e…fb2bb`](https://atlantic.pharosscan.xyz/tx/0x6f487c2e32188ee733105fcefadafca21b00292d572404f9d4269fb5b10fb2bb) | `34653342` | `0x1` | `70288` (`0.000070288 PHRS`) | **Sponsor** (locked vault `300 → 299.999929712 PHRS`) | `Sponsored` event: `reservedWei = 1000000000000000`, `remainingWei = 4000000000000000`; A budget `0.005 → 0.004 PHRS`; A balance delta `0`; `voucherUsed[A][1] = true` |
| **C + A's voucher (spoof)** | [`0xc288ea55…866e`](https://atlantic.pharosscan.xyz/tx/0xc288ea55c7f9fec56fd09a47ce4fe7a3ce0e2a8a63cb0e1a671aa76c2229866e) | `34653354` | `0x0` | `37562` (`0.000037562 PHRS`) | **Sender C** (`0.01994988 → 0.019912318 PHRS`) | declined (`voucher.sender != ctx.sender`); no `Sponsored` log; A budget unchanged at `0.004 PHRS`; sponsor vault unchanged |
| **A + replayed voucher** | [`0xbf3854c9…c9ca`](https://atlantic.pharosscan.xyz/tx/0xbf3854c9bad89203093f1c169a9f3a99f3a6f72ff4c90e19f7be8d9f0896c9ca) | `34653370` | `0x0` | `40408` (`0.000040408 PHRS`) | **Sender A** (`0.019921651 → 0.019881243 PHRS`) | declined (`voucherUsed[A][1]`); no `Sponsored` log; A budget unchanged at `0.004 PHRS`; sponsor vault unchanged |

Boundary summary:

- **Identity isolation:** C cannot spend A's voucher or quota; C's declined transaction is included
  as `status = 0x0`, consumes C's nonce and charges C's own balance — the protocol rule for a
  sponsor decline.
- **Replay protection:** the same voucher cannot be used twice; the second attempt is declined and
  charged to A.
- **Fee attribution:** the approved transaction's gas came from the sponsor's `SponsorRegistry`
  locked balance (`-0.000070288 PHRS`), while A's balance delta is exactly `0`.
- **Quota accounting:** `willPay` reserved exactly `gasLimit × maxFeePerGas = 0.001 PHRS`
  (A: `0.005 → 0.004`); declined calls did not change the budget.
- **`Sponsored` event** is emitted only on approval (`reservedWei`, `remainingWei`, `voucherNonce`,
  `voucherChecked`).

Full raw data (receipts, decoded 0x53 envelopes, before/after snapshots, balances, nonces, block
numbers): `evidence/live-sponsor-evidence.json`.

## 3. Official ChallengeSponsor boundary evidence (shared Step 2 requirement)

Collected with the official starter kit's `challenge:01` and `challenge:02` exercises against
`ChallengeSponsor 0xfa219F1493D5ee63cEbC266327E40F0A299D431B` and `ReferenceApp`
`0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983` (verdicts `allPassed: true`). Raw data and
reproduction commands: `evidence/official-challenge/`.

| Boundary | Tx | Type | Status | Fee bearer | Fee |
|---|---|---|---|---|---|
| C spoof (`payerData` impersonates A) | [`0xbe0b3cd8…954f`](https://atlantic.pharosscan.xyz/tx/0xbe0b3cd83b7ee7ab0a446eb094b6da555469255ebcc7f5bacd2f153d5211954f) | `0x53` | `0x0` | Sender C | `0.00002912 PHRS` |
| A tamper (`value = 1 wei`) | [`0x4c4d0111…64fb`](https://atlantic.pharosscan.xyz/tx/0x4c4d0111f5c1f928fa94006ab07344decd218c29e8cb8b020ae294e00bea64fb) | `0x53` | `0x0` | Sender A | `0.000027399 PHRS` |
| **B control (`run(1)`)** | [`0x84c135a3…480b`](https://atlantic.pharosscan.xyz/tx/0x84c135a3b5616dfbcbf1566cbaf4d9b0f5afa031b7515a4a50937cd24204480b) | `0x53` | `0x1` | ChallengeSponsor | `0.000034266 PHRS` (B delta `0`) |
| A approved `run(0)` reverts | [`0xf6fa4c9d…5be9`](https://atlantic.pharosscan.xyz/tx/0xf6fa4c9d555d59b51532c554a43fcbc0f1b98a8de84192c270be0b42435c5be9) | `0x53` | `0x0` | ChallengeSponsor | `0.000034233 PHRS`; A quota spent |
| A direct `willPay` call (self-paid) | [`0x5713c987…cfb4`](https://atlantic.pharosscan.xyz/tx/0x5713c98785a5d098ea12e6e1897d7c165b2a785236b947855808c98043e7cfb4) | `0x02` | `0x1` | Sender A | `0.00002995 PHRS` |

These cover the required boundaries: identity/call isolation, fee attribution and quota accounting,
the Account B control transaction, and the protocol rule that an approved call whose target reverts
still consumes sponsor quota.

## 4. Reproducibility

```bash
# 1. Contract tests (28 tests: unit, fuzz, parallel write-set proof)
npm install
forge test -vv

# 2. Re-verify the recorded live transactions from chain (read-only; no keys needed beyond RPC)
node scripts/verify-evidence.mjs

# 3. Full re-deployment (optional; requires a funded Atlantic deployer and A/B/C keys in .env)
npm run deploy
npm run configure
npm run demo
```

`node scripts/verify-evidence.mjs` output for this submission:

```
status: EVIDENCE_VERIFIED
A-valid-voucher   : ok, status 1, block 34653342, reservedWei 1000000000000000, remainingWei 4000000000000000
C-spoofed-voucher : ok, status 0, block 34653354, sponsoredLogs 0
A-replayed-voucher: ok, status 0, block 34653370, sponsoredLogs 0
voucherUsedOnChain: true
quotaAfterValidTx : true
```

## 5. Secret scan

- `.env` is gitignored; only `.env.example` (variable names, empty values) is tracked.
- Repository contains no private keys, mnemonics, keystores or credentials.
- All addresses in this document are public on-chain addresses.
