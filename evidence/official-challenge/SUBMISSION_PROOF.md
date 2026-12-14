# Submission Boundary & Fee Attribution Proof

- **Environment**: Pharos Atlantic Testnet (Chain ID `688689`)
- **Secret Scan**: Passed configured-key and assignment checks
- **Attribution Method**: Per-transaction `0x53` envelope, `receipt.gasUsed * effectiveGasPrice`, sender balance delta, and decoded Payer policy logs (independent of shared Vault balance noise).

## Confirmed On-Chain Transactions

| Step / Boundary | Type | Receipt Status | Sender | Actual Gas Fee | Fee Bearer | Explorer Link |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `01-identity-and-call-isolation/cSpoofAttempt` | `0x53` | REVERTED (0x0) | `0x94C89265...` | `0.00002912 PROS` | Sender (0x94C89265D7f3dc92205c23C523104d303f5D2832) | [0xbe0b3cd83b...](https://atlantic.pharosscan.xyz/tx/0xbe0b3cd83b7ee7ab0a446eb094b6da555469255ebcc7f5bacd2f153d5211954f) |
| `01-identity-and-call-isolation/aTamperAttempt` | `0x53` | REVERTED (0x0) | `0x38B0bEcF...` | `0.000027399 PROS` | Sender (0x38B0bEcF230C9Aa9Cbef309d8C79e07d4bB6aA7c) | [0x4c4d0111f5...](https://atlantic.pharosscan.xyz/tx/0x4c4d0111f5c1f928fa94006ab07344decd218c29e8cb8b020ae294e00bea64fb) |
| `01-identity-and-call-isolation/bControlAttempt` | `0x53` | SUCCESS (0x1) | `0xF61e5eE1...` | `0.000034266 PROS` | Payer (0xfa219F1493D5ee63cEbC266327E40F0A299D431B) via SponsorRegistry | [0x84c135a3b5...](https://atlantic.pharosscan.xyz/tx/0x84c135a3b5616dfbcbf1566cbaf4d9b0f5afa031b7515a4a50937cd24204480b) |
| `02-revert-and-ledger-forensics/aRevertStep` | `0x53` | REVERTED (0x0) | `0x38B0bEcF...` | `0.000034233 PROS` | Payer (0xfa219F1493D5ee63cEbC266327E40F0A299D431B) via SponsorRegistry | [0xf6fa4c9d55...](https://atlantic.pharosscan.xyz/tx/0xf6fa4c9d555d59b51532c554a43fcbc0f1b98a8de84192c270be0b42435c5be9) |
| `02-revert-and-ledger-forensics/aDirectWillPayStep` | `0x2` | SUCCESS (0x1) | `0x38B0bEcF...` | `0.00002995 PROS` | Sender (0x38B0bEcF230C9Aa9Cbef309d8C79e07d4bB6aA7c) | [0x5713c98785...](https://atlantic.pharosscan.xyz/tx/0x5713c98785a5d098ea12e6e1897d7c165b2a785236b947855808c98043e7cfb4) |

## Reproduction Commands

```bash
cp .env.example .env   # Reviewer populates held-back A / B / C test keys
npm ci
./lab preflight
npm run challenge:01 -- --broadcast
npm run challenge:02 -- --broadcast
```
