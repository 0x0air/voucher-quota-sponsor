// SPDX-License-Identifier: Apache-2.0
// Zero-key, read-only replay of the recorded eth_call decision matrix at its stated block,
// plus the extra boundary cases recorded in evidence/decision-matrix-extra.json.
// Needs only PHAROS_RPC_URL; never signs, never sends a transaction, never writes a file.
import { ethers } from 'ethers';
import { artifact, assertChain, getProvider, loadEnv, readDeployment, readJson } from './lib/common.mjs';

const tag = (n) => '0x' + BigInt(n).toString(16);

const EXPECTED_RECORDED = {
  'A-valid-voucher-nonce2': true,
  'C-uses-A-voucher': false,
  'A-replayed-voucher-nonce1': false,
  'A-wrong-calldata-same-selector': false,
  'A-wrong-selector': false,
  'A-nonzero-value': false,
  'A-gaslimit-over-policy-cap': false,
  'A-maxfee-over-policy-cap': false,
  'A-gas-over-voucher-max': false,
  'A-malformed-payerdata': false,
  'A-run0-with-run1-voucher': false,
  'A-run0-voucher-for-run0': true,
  'A-effective-priority-over-max-fee': false,
  'A-zero-gaslimit': false,
};

const EXPECTED_EXTRA = {
  'extra-B-replayed-voucher-nonce1': false,
  'extra-B-uses-A-voucher': false,
  'extra-A-run1-with-run0-voucher': false,
  'extra-A-non-allowlisted-target': false,
  'extra-A-gaslimit-equals-voucher-cap': true,
  'extra-A-gaslimit-over-voucher-cap': false,
  'extra-A-maxfee-equals-voucher-cap': true,
  'extra-A-sigv-29': false,
  'extra-A-low-s-boundary': false,
};

function checkCaseSet(label, cases, expected) {
  const keys = Object.keys(expected);
  const ids = cases.map((c) => c.id);
  if (ids.length !== keys.length || keys.some((k) => !ids.includes(k))) {
    throw new Error(label + ' case ids do not match the expected set');
  }
  for (const c of cases) {
    if (c.expect !== expected[c.id]) throw new Error(label + ' case ' + c.id + ' has an unexpected expect');
  }
}

async function main() {
  const env = loadEnv();
  const provider = getProvider(env);
  await assertChain(provider);
  const dep = readDeployment();
  const { abi } = artifact();
  const iface = new ethers.Interface(abi);
  const dm = readJson('evidence/decision-matrix.json');
  const extra = readJson('evidence/decision-matrix-extra.json');
  if (dm.sponsor.toLowerCase() !== dep.address.toLowerCase()) {
    throw new Error('decision-matrix sponsor does not match deployments/atlantic.json');
  }
  if (extra.sponsor.toLowerCase() !== dep.address.toLowerCase() || extra.blockNumber !== dm.blockNumber) {
    throw new Error('decision-matrix-extra sponsor/blockNumber does not match decision-matrix.json');
  }
  checkCaseSet('recorded', dm.cases || [], EXPECTED_RECORDED);
  checkCaseSet('extra', extra.cases || [], EXPECTED_EXTRA);
  const blk = tag(dm.blockNumber);

  const cases = [
    ...dm.cases.map((c) => ({ ...c, source: 'recorded' })),
    ...(extra.cases || []).map((c) => ({ ...c, source: 'extra' })),
  ];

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
    const pass = error === null && result === c.expect && result === c.result;
    results.push({ id: c.id, source: c.source, from: c.from, expect: c.expect, result, pass, error });
    console.log((pass ? 'PASS' : 'FAIL') + ' ' + c.id + ' -> ' + String(result));
  }

  const recorded = results.filter((r) => r.source === 'recorded');
  const extraResults = results.filter((r) => r.source === 'extra');
  const allPassed =
    recorded.length === dm.cases.length &&
    recorded.every((r) => r.pass) &&
    extraResults.length === (extra.cases || []).length &&
    extraResults.every((r) => r.pass) &&
    results.every((r) => r.pass);
  console.log(
    JSON.stringify(
      {
        status: allPassed ? 'DECISION_MATRIX_REPLAYED' : 'DECISION_MATRIX_MISMATCH',
        sponsor: dep.address,
        blockNumber: dm.blockNumber,
        recordedCases: recorded.length,
        extraCases: extraResults.length,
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
