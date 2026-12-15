// SPDX-License-Identifier: Apache-2.0
// Zero-key: verifies the deployed runtime bytecode equals the local forge build output,
// ignoring only the immutable-value byte ranges recorded by solc.
import { artifact, assertChain, getProvider, loadEnv, readDeployment } from './lib/common.mjs';

async function main() {
  const env = loadEnv();
  const provider = getProvider(env);
  await assertChain(provider);
  const dep = readDeployment();
  const art = artifact();
  const local = Buffer.from(String(art.deployedBytecode.object).replace(/^0x/, ''), 'hex');
  const chain = Buffer.from((await provider.getCode(dep.address)).replace(/^0x/, ''), 'hex');
  const refs = art.deployedBytecode.immutableReferences || {};
  if (Object.keys(refs).length === 0) {
    console.error(
      'No immutableReferences found in the forge artifact. Use Foundry >= 1.10 (run `foundryup`) and rebuild with `forge build`.'
    );
    process.exit(1);
  }
  const mask = new Set();
  for (const arr of Object.values(refs)) {
    for (const r of arr) for (let i = r.start; i < r.start + r.length; i++) mask.add(i);
  }
  let diffs = 0;
  let masked = 0;
  const n = Math.min(local.length, chain.length);
  for (let i = 0; i < n; i++) {
    if (mask.has(i)) {
      masked++;
      continue;
    }
    if (local[i] !== chain[i]) diffs++;
  }
  const ok = local.length === chain.length && diffs === 0;
  console.log(
    JSON.stringify(
      {
        status: ok ? 'BYTECODE_MATCH' : 'BYTECODE_MISMATCH',
        sponsor: dep.address,
        localRuntimeBytes: local.length,
        onChainRuntimeBytes: chain.length,
        immutableRanges: Object.values(refs).flat().length,
        immutableBytesMasked: masked,
        unmaskedByteDiffs: diffs,
        allPassed: ok,
      },
      null,
      2
    )
  );
  if (!ok) process.exit(1);
}

main().catch((e) => {
  console.error('BYTECODE VERIFY FAILED:', String(e?.shortMessage || e?.message || e).slice(0, 400));
  process.exit(1);
});
