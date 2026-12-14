// SPDX-License-Identifier: Apache-2.0
// Read-only re-verification of the live sponsor evidence.
// Fetches the recorded transactions from Atlantic and re-checks receipts, events and quota state.
import { ethers } from 'ethers';
import { artifact, CHAIN_ID, loadEnv, readDeployment, readJson, walletFor } from './lib/common.mjs';

const SPONSORED_TOPIC = ethers.id('Sponsored(address,address,bytes4,uint64,uint256,uint256,uint256,bool)');

async function main() {
  const env = loadEnv();
  const provider = walletFor(env, 'PRIVATE_KEY_DEPLOYER').provider;
  const dep = readDeployment();
  const { abi } = artifact();
  const sponsor = new ethers.Contract(dep.address, abi, provider);
  const iface = new ethers.Interface(abi);
  const evidence = readJson('evidence/live-sponsor-evidence.json');
  const voucher = evidence.voucher;

  const results = [];
  for (const c of evidence.cases) {
    const receipt = await provider.getTransactionReceipt(c.txHash);
    if (!receipt) {
      results.push({ case: c.id, ok: false, reason: 'receipt not found' });
      continue;
    }
    const sponsored = [];
    for (const log of receipt.logs || []) {
      if (log.address.toLowerCase() === dep.address.toLowerCase() && log.topics[0] === SPONSORED_TOPIC) {
        const parsed = iface.parseLog(log);
        sponsored.push({
          sender: parsed.args.sender,
          reservedWei: parsed.args.reservedWei.toString(),
          remainingWei: parsed.args.remainingWei.toString(),
          voucherNonce: parsed.args.voucherNonce.toString(),
          voucherChecked: parsed.args.voucherChecked,
        });
      }
    }
    const expectStatus = c.id === 'A-valid-voucher' ? 1 : 0;
    const expectLogs = c.id === 'A-valid-voucher' ? 1 : 0;
    const ok =
      receipt.status === expectStatus &&
      receipt.status === c.receipt.status &&
      receipt.blockNumber === c.receipt.blockNumber &&
      sponsored.length === expectLogs &&
      (c.id !== 'A-valid-voucher' ||
        (sponsored[0].reservedWei === evidence.expectedReserveWei &&
          sponsored[0].voucherNonce === voucher.nonce &&
          sponsored[0].voucherChecked === true));
    results.push({
      case: c.id,
      ok,
      status: receipt.status,
      blockNumber: receipt.blockNumber,
      sponsoredLogs: sponsored.length,
      reservedWei: sponsored[0]?.reservedWei ?? null,
      remainingWei: sponsored[0]?.remainingWei ?? null,
    });
  }

  const accountA = evidence.cases[0].sender;
  const currentBudget = (await sponsor.remainingBudgetWei(accountA)).toString();
  const voucherUsed = await sponsor.voucherUsed(accountA, voucher.nonce);
  const stateChecks = {
    voucherUsedOnChain: voucherUsed === true,
    quotaAfterValidTx: currentBudget === evidence.cases[0].after.accountA.remainingBudgetWei,
  };
  const allPassed = results.every((r) => r.ok) && Object.values(stateChecks).every(Boolean);

  console.log(
    JSON.stringify(
      {
        status: allPassed ? 'EVIDENCE_VERIFIED' : 'EVIDENCE_MISMATCH',
        chainId: Number(CHAIN_ID),
        sponsor: dep.address,
        cases: results,
        stateChecks,
        allPassed,
      },
      null,
      2
    )
  );
  if (!allPassed) process.exit(1);
}

main().catch((e) => {
  console.error('VERIFY FAILED:', String(e?.shortMessage || e?.message || e).slice(0, 400));
  process.exit(1);
});
