# Official ChallengeSponsor evidence — provenance

The files in this directory were produced with the official Pharos starter kit:

- Repository: https://github.com/code-tsao/pharos-sponsored-tx-challenge-starter-kit (release `v0.20.0`, tag commit `9e5d8d65ab04525ca082cc3f1d99bc3fba689e9d`)
- Sponsor: `ChallengeSponsor 0xfa219F1493D5ee63cEbC266327E40F0A299D431B`
- Target: `ReferenceApp 0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983` (`run(uint256)`)
- Accounts: the cohort's pre-activated A / B / C wallets

Commands used (inside the starter kit, with the cohort A/B/C keys in `.env`):

```bash
npm ci
./lab preflight
npm run challenge:01 -- --broadcast --ci
npm run challenge:02 -- --broadcast --ci
./lab proof-pack
```

They are reused here as the shared Step 2 boundary evidence: identity/call isolation (C spoof,
A tamper), fee attribution and quota accounting (approved `run(0)` revert still consumes quota,
self-paid direct `willPay`), and the Account B control transaction.

`SUBMISSION_PROOF.md` inside this directory is the starter kit's generated proof; its
"Reproduction Commands" refer to the starter kit's `./lab` scripts, which are not part of this
repository. To reproduce the evidence, clone the starter kit above and run the commands with your
own A/B/C keys.

Note on token naming: the starter kit labels the Atlantic testnet gas token "PROS" in places;
the explorer and the official challenge page show it as **PHRS**. They refer to the same testnet
gas asset; the mainnet PROS token (used for the 1,500 $PROS prize) is not involved.
