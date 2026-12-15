// SPDX-License-Identifier: Apache-2.0
// Read-only re-verification of the live sponsor evidence.
// Needs only PHAROS_RPC_URL (no private keys). Re-checks receipts, raw 0x53 envelopes, events,
// fee attribution and current quota state from the chain.
import { ethers } from 'ethers';
import { decodeSponsoredTransaction } from './lib/sponsored_tx.js';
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

const SPONSORED_TOPIC = ethers.id('Sponsored(address,address,bytes4,uint64,uint256,uint256,uint256,bool)');
const REGISTRY_ABI = ['function lockedBalanceOf(address) view returns (uint256)'];
const tag = (n) => '0x' + BigInt(n).toString(16);

/** Re-reads a recorded before/after snapshot from chain at its stated block height. */
async function requerySnapshot(c, snap, provider, sponsor, registry, sponsorAddr) {
  const blk = tag(snap.block);
  const who = c.sender;
  const [bal, budget, locked] = await Promise.all([
    provider.getBalance(who, blk),
    sponsor.remainingBudgetWei(who, { blockTag: blk }),
    registry.lockedBalanceOf(sponsorAddr, { blockTag: blk }),
  ]);
  return {
    balanceWei: bal.toString(),
    remainingBudgetWei: budget.toString(),
    registryLockedWei: locked.toString(),
  };
}

async function main() {
  const env = loadEnv();
  const provider = getProvider(env);
  await assertChain(provider);
  const dep = readDeployment();
  const { abi } = artifact();
  const sponsor = new ethers.Contract(dep.address, abi, provider);
  const iface = new ethers.Interface(abi);
  const registry = new ethers.Contract(REGISTRY, REGISTRY_ABI, provider);
  const evidence = readJson('evidence/live-sponsor-evidence.json');
  const sponsorAddr = dep.address.toLowerCase();
  const voucherList = Object.values(evidence.vouchers || {});

  const results = [];
  for (const c of evidence.cases || []) {
    const receipt = await provider.getTransactionReceipt(c.txHash);
    if (!receipt) {
      results.push({ case: c.id, ok: false, reason: 'receipt not found' });
      continue;
    }
    let decoded = null;
    let decodeError = null;
    try {
      decoded = decodeSponsoredTransaction(c.rawTx);
    } catch (e) {
      decodeError = String(e?.message || e).slice(0, 160);
    }
    const sponsored = [];
    for (const log of receipt.logs || []) {
      if (log.address.toLowerCase() === sponsorAddr && log.topics[0] === SPONSORED_TOPIC) {
        const parsed = iface.parseLog(log);
        sponsored.push({
          sender: parsed.args.sender,
          target: parsed.args.target,
          selector: parsed.args.selector,
          reservedWei: parsed.args.reservedWei.toString(),
          remainingWei: parsed.args.remainingWei.toString(),
          voucherNonce: parsed.args.voucherNonce.toString(),
          voucherChecked: parsed.args.voucherChecked,
        });
      }
    }
    const approved = c.expectedApproved === true;
    const fee = BigInt(receipt.gasUsed) * BigInt(receipt.gasPrice);
    // Re-read the recorded before/after snapshots at their stated block heights and compute every
    // delta from chain data, not from the JSON's own numbers.
    const rb = await requerySnapshot(c, c.before, provider, sponsor, registry, dep.address);
    const ra = await requerySnapshot(c, c.after, provider, sponsor, registry, dep.address);
    const vaultDelta = BigInt(rb.registryLockedWei) - BigInt(ra.registryLockedWei);
    const senderDelta = BigInt(rb.balanceWei) - BigInt(ra.balanceWei);
    const quotaDelta = BigInt(rb.remainingBudgetWei) - BigInt(ra.remainingBudgetWei);
    const reserve = BigInt(evidence.expectedReserveWei);
    const matchedVoucher = voucherList.find(
      (v) => String(v.payerData || '').toLowerCase() === String(c.voucherPayerData || '').toLowerCase()
    );
    const expectedVoucherNonce = c.voucherNonce ?? (matchedVoucher ? matchedVoucher.nonce : null);

    const checks = {
      status: receipt.status === c.receipt.status && receipt.status === (approved ? 1 : 0),
      block: receipt.blockNumber === c.receipt.blockNumber,
      blockRange: c.before.block <= receipt.blockNumber && receipt.blockNumber <= c.after.block,
      snapshotAddresses:
        c.before[c.slot].address.toLowerCase() === c.sender.toLowerCase() &&
        c.after[c.slot].address.toLowerCase() === c.sender.toLowerCase(),
      historicalSnapshotsMatch:
        rb.balanceWei === BigInt(c.before[c.slot].balanceWei).toString() &&
        rb.remainingBudgetWei === BigInt(c.before[c.slot].remainingBudgetWei).toString() &&
        rb.registryLockedWei === BigInt(c.before.registryLockedWei).toString() &&
        ra.balanceWei === BigInt(c.after[c.slot].balanceWei).toString() &&
        ra.remainingBudgetWei === BigInt(c.after[c.slot].remainingBudgetWei).toString() &&
        ra.registryLockedWei === BigInt(c.after.registryLockedWei).toString(),
      fromTo:
        receipt.from.toLowerCase() === c.sender.toLowerCase() &&
        receipt.to.toLowerCase() === REFERENCE_APP.toLowerCase(),
      decodedEnvelope:
        !!decoded &&
        decoded.hash.toLowerCase() === String(c.txHash).toLowerCase() &&
        decoded.hash.toLowerCase() === String(c.decodedTx.hash).toLowerCase() &&
        decoded.sender.toLowerCase() === c.sender.toLowerCase() &&
        decoded.payer.toLowerCase() === sponsorAddr &&
        decoded.payerData.toLowerCase() === c.voucherPayerData.toLowerCase() &&
        decoded.to.toLowerCase() === REFERENCE_APP.toLowerCase() &&
        decoded.chainId === CHAIN_ID &&
        decoded.value === 0n &&
        decoded.data.toLowerCase() === c.decodedTx.data.toLowerCase() &&
        decoded.nonce.toString() === String(c.decodedTx.nonce) &&
        decoded.gasLimit.toString() === String(c.decodedTx.gasLimit) &&
        decoded.maxFeePerGas.toString() === String(c.decodedTx.maxFeePerGas) &&
        decoded.upfrontMaxCostWei.toString() === String(c.decodedTx.upfrontMaxCostWei),
      voucherMatched: !!matchedVoucher && expectedVoucherNonce !== null,
      eventCount: sponsored.length === (approved ? 1 : 0),
      eventFields:
        !approved ||
        (sponsored.length === 1 &&
          sponsored[0].sender.toLowerCase() === c.sender.toLowerCase() &&
          sponsored[0].target.toLowerCase() === REFERENCE_APP.toLowerCase() &&
          sponsored[0].selector.toLowerCase() === RUN_SELECTOR.toLowerCase() &&
          sponsored[0].reservedWei === reserve.toString() &&
          sponsored[0].remainingWei === (BigInt(rb.remainingBudgetWei) - reserve).toString() &&
          sponsored[0].voucherNonce === String(expectedVoucherNonce) &&
          sponsored[0].voucherChecked === true),
      feeAttribution: approved ? vaultDelta === fee && senderDelta === 0n : vaultDelta === 0n && senderDelta === fee,
      quotaDelta: approved ? quotaDelta === reserve : quotaDelta === 0n,
    };
    const ok = Object.values(checks).every(Boolean) && !decodeError;
    results.push({
      case: c.id,
      ok,
      status: receipt.status,
      blockNumber: receipt.blockNumber,
      gasUsed: receipt.gasUsed.toString(),
      feeWei: fee.toString(),
      vaultDeltaWei: vaultDelta.toString(),
      senderDeltaWei: senderDelta.toString(),
      quotaDeltaWei: quotaDelta.toString(),
      sponsoredLogs: sponsored.length,
      historicalSnapshots: { before: rb, after: ra },
      checks,
      ...(decodeError ? { decodeError } : {}),
    });
  }

  const caseA = (evidence.cases || []).find((c) => c.slot === 'A');
  const caseB = (evidence.cases || []).find((c) => c.slot === 'B');
  const caseC = (evidence.cases || []).find((c) => c.slot === 'C');
  const code = await provider.getCode(dep.address);
  const deployReceipt = await provider.getTransactionReceipt(dep.deployTxHash);
  const lockedWei = (await registry.lockedBalanceOf(dep.address)).toString();
  const budget = async (a) => (a ? (await sponsor.remainingBudgetWei(a)).toString() : null);
  const stateChecks = {
    contractCodePresent: !!code && code.length > 2,
    deployTxFound: !!deployReceipt && deployReceipt.contractAddress?.toLowerCase() === sponsorAddr,
    referenceAppSelectorAllowed: (await sponsor.allowedSelectorFor(REFERENCE_APP, RUN_SELECTOR)) === true,
    sponsorVaultLocked: BigInt(lockedWei) > ethers.parseEther('299'),
    voucherUsedA1: !!caseA && (await sponsor.voucherUsed(caseA.sender, 1n)) === true,
    voucherUsedA2RemainsFalse: !!caseA && (await sponsor.voucherUsed(caseA.sender, 2n)) === false,
    voucherUsedB1: !!caseB && (await sponsor.voucherUsed(caseB.sender, 1n)) === true,
    voucherUsedC2RemainsFalse: !!caseC && (await sponsor.voucherUsed(caseC.sender, 2n)) === false,
    budgetA: !!caseA && (await budget(caseA.sender)) === ethers.parseEther('0.004').toString(),
    budgetB: !!caseB && (await budget(caseB.sender)) === ethers.parseEther('0.004').toString(),
    budgetC: !!caseC && (await budget(caseC.sender)) === ethers.parseEther('0.005').toString(),
  };
  const allPassed = results.length === 4 && results.every((r) => r.ok) && Object.values(stateChecks).every(Boolean);

  console.log(
    JSON.stringify(
      {
        status: allPassed ? 'EVIDENCE_VERIFIED' : 'EVIDENCE_MISMATCH',
        chainId: Number(CHAIN_ID),
        sponsor: dep.address,
        cases: results,
        stateChecks,
        historicalSnapshotsRequeried: true,
        sponsorVaultLockedWei: lockedWei,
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
