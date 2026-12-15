// SPDX-License-Identifier: Apache-2.0
// Zero-key, read-only replay of the recorded eth_call decision matrix at its stated block,
// plus a few extra read-only cases built from the vouchers already recorded in the evidence.
// Needs only PHAROS_RPC_URL; never signs, never sends a transaction, never writes a file.
import { ethers } from 'ethers';
import {
  artifact,
  assertChain,
  CHAIN_ID,
  getProvider,
  loadEnv,
  readDeployment,
  readJson,
  REFERENCE_APP,
  REGISTRY,
  RUN_SELECTOR,
} from './lib/common.mjs';

const tag = (n) => '0x' + BigInt(n).toString(16);
const MAX_FEE = 10_000_000_000n;
const RUN = new ethers.Interface(['function run(uint256)']);

async function main() {
  const env = loadEnv();
  const provider = getProvider(env);
  await assertChain(provider);
  const dep = readDeployment();
  const { abi } = artifact();
  const iface = new ethers.Interface(abi);
  const dm = readJson('evidence/decision-matrix.json');
  const live = readJson('evidence/live-sponsor-evidence.json');
  if (dm.sponsor.toLowerCase() !== dep.address.toLowerCase()) {
    throw new Error('decision-matrix sponsor does not match deployments/atlantic.json');
  }
  const blk = tag(dm.blockNumber);

  const cases = dm.cases.map((c) => ({ ...c, source: 'recorded' }));

  // Extra zero-key cases constructed only from vouchers already in the evidence files.
  const run1 = RUN.encodeFunctionData('run', [1n]);
  const accountA = live.cases.find((c) => c.slot === 'A').sender;
  const accountB = live.cases.find((c) => c.slot === 'B').sender;
  const mkCtx = (sender, to, data, payerData) => [
    CHAIN_ID,
    sender,
    0n,
    100_000n,
    MAX_FEE,
    0n,
    [[to, 0n, data]],
    payerData,
  ];
  const voucherA2 = dm.freshVoucherPayerData;
  const voucherA3Run0 = dm.run0VoucherPayerData;
  const voucherB1 = live.vouchers.B1.payerData;
  cases.push(
    {
      id: 'extra-B-replayed-voucher-nonce1',
      from: accountB,
      expect: false,
      source: 'extra',
      note: 'B reuses its control voucher (nonce 1, already consumed)',
      ctx: mkCtx(accountB, REFERENCE_APP, run1, voucherB1),
    },
    {
      id: 'extra-B-uses-A-voucher',
      from: accountB,
      expect: false,
      source: 'extra',
      note: 'B uses A voucher nonce 2 -> voucher.sender mismatch',
      ctx: mkCtx(accountB, REFERENCE_APP, run1, voucherA2),
    },
    {
      id: 'extra-A-run1-with-run0-voucher',
      from: accountA,
      expect: false,
      source: 'extra',
      note: 'run(1) calldata with a voucher signed for run(0) -> callDataHash mismatch',
      ctx: mkCtx(accountA, REFERENCE_APP, run1, voucherA3Run0),
    },
    {
      id: 'extra-A-non-allowlisted-target',
      from: accountA,
      expect: false,
      source: 'extra',
      note: 'target SponsorRegistry is not allowlisted',
      ctx: mkCtx(accountA, REGISTRY, run1, voucherA2),
    }
  );

  const results = [];
  for (const c of cases) {
    if (!Array.isArray(c.ctx)) throw new Error('missing ctx for case ' + c.id);
    const data = iface.encodeFunctionData('willPay', [c.ctx]);
    let result = null;
    let error = null;
    try {
      const ret = await provider.send('eth_call', [{ from: c.from, to: dep.address, data }, blk]);
      result = iface.decodeFunctionResult('willPay', ret)[0];
    } catch (e) {
      error = String(e?.shortMessage || e?.message || e).slice(0, 200);
    }
    const pass = error === null && result === c.expect && (c.source === 'extra' || result === c.result);
    results.push({ id: c.id, source: c.source, from: c.from, expect: c.expect, result, pass, error });
    console.log((pass ? 'PASS' : 'FAIL') + ' ' + c.id + ' -> ' + String(result));
  }

  const recorded = results.filter((r) => r.source === 'recorded');
  const extra = results.filter((r) => r.source === 'extra');
  const allPassed =
    recorded.length === dm.cases.length &&
    recorded.every((r) => r.pass) &&
    extra.every((r) => r.pass) &&
    results.every((r) => r.pass);
  console.log(
    JSON.stringify(
      {
        status: allPassed ? 'DECISION_MATRIX_REPLAYED' : 'DECISION_MATRIX_MISMATCH',
        sponsor: dep.address,
        blockNumber: dm.blockNumber,
        recordedCases: recorded.length,
        extraCases: extra.length,
        allPassed,
      },
      null,
      2
    )
  );
  if (!allPassed) process.exit(1);
}

main().catch((e) => {
  console.error('REPLAY FAILED:', String(e?.shortMessage || e?.message || e).slice(0, 400));
  process.exit(1);
});
