// SPDX-License-Identifier: Apache-2.0
// Zero-key, read-only replay of the recorded eth_call decision matrix at its stated block,
// plus the extra boundary cases recorded in evidence/decision-matrix-extra.json.
// Needs only PHAROS_RPC_URL; never signs, never sends a transaction, never writes a file.
import { ethers } from 'ethers';
import { artifact, assertChain, getProvider, loadEnv, readDeployment, readJson } from './lib/common.mjs';

const tag = (n) => '0x' + BigInt(n).toString(16);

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
