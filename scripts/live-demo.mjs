// SPDX-License-Identifier: Apache-2.0
// Live demonstration against the deployed VoucherQuotaSponsor on Pharos Atlantic:
//   1. Account A + valid EIP-712 voucher (nonce 1) -> approved, sponsor pays gas, quota reserved
//   2. Account C + A's UNUSED voucher (nonce 2)    -> declined (sender mismatch), C has budget and pays gas
//   3. Account A + replayed voucher (nonce 1)      -> declined (nonce used), A pays gas
//   4. Account B + valid EIP-712 voucher (nonce 1) -> approved control on this sponsor
import { ethers } from 'ethers';
import { signSponsoredTransaction, decodeSponsoredTransaction } from './lib/sponsored_tx.js';
import {
  artifact,
  assertChain,
  CHAIN_ID,
  explorerTx,
  loadEnv,
  readDeployment,
  REFERENCE_APP,
  REGISTRY,
  RUN_SELECTOR,
  walletFor,
  writeJson,
} from './lib/common.mjs';

const MAX_FEE = 10_000_000_000n; // 10 gwei, equals the policy + registry cap
const TX_GAS_LIMIT = 100_000n;
const VOUCHER_MAX_GAS = 150_000n;
const RUN = new ethers.Interface(['function run(uint256)']);

const REGISTRY_ABI = ['function lockedBalanceOf(address) view returns (uint256)'];
const SPONSORED_TOPIC = ethers.id('Sponsored(address,address,bytes4,uint64,uint256,uint256,uint256,bool)');

async function main() {
  const env = loadEnv();
  const deployer = walletFor(env, 'PRIVATE_KEY_DEPLOYER');
  const provider = deployer.provider;
  await assertChain(provider);
  const accountA = walletFor(env, 'PRIVATE_KEY_A');
  const accountB = walletFor(env, 'PRIVATE_KEY_B');
  const accountC = walletFor(env, 'PRIVATE_KEY_C');
  const dep = readDeployment();
  const { abi } = artifact();
  const sponsorAddress = dep.address;
  const sponsor = new ethers.Contract(sponsorAddress, abi, provider);
  const registry = new ethers.Contract(REGISTRY, REGISTRY_ABI, provider);

  // Preflight: fail before sending anything if the deployment is not configured as expected.
  const config = {
    paused: await sponsor.paused(),
    voucherRequired: await sponsor.voucherRequired(),
    authorizer: await sponsor.authorizer(),
    owner: await sponsor.owner(),
    maxGasLimitPerTx: (await sponsor.maxGasLimitPerTx()).toString(),
    maxFeePerGasCap: (await sponsor.maxFeePerGasCap()).toString(),
    runSelectorAllowed: await sponsor.allowedSelectorFor(REFERENCE_APP, RUN_SELECTOR),
  };
  if (config.paused) throw new Error('sponsor is paused');
  if (!config.voucherRequired) throw new Error('voucherRequired is false');
  if (config.authorizer.toLowerCase() !== deployer.address.toLowerCase()) {
    throw new Error('authorizer is not the deployer: ' + config.authorizer);
  }
  if (BigInt(config.maxFeePerGasCap) < MAX_FEE) throw new Error('maxFeePerGasCap below 10 gwei');
  if (BigInt(config.maxGasLimitPerTx) < TX_GAS_LIMIT) throw new Error('maxGasLimitPerTx below 100k');
  if (!config.runSelectorAllowed) throw new Error('ReferenceApp run selector is not allowlisted');

  const runData = RUN.encodeFunctionData('run', [1n]);
  if (runData.slice(0, 10).toLowerCase() !== RUN_SELECTOR.toLowerCase()) throw new Error('selector mismatch');
  const callDataHash = ethers.keccak256(runData);

  const domain = {
    name: 'VoucherQuotaSponsor',
    version: '1',
    chainId: Number(CHAIN_ID),
    verifyingContract: sponsorAddress,
  };
  const types = {
    Voucher: [
      { name: 'sender', type: 'address' },
      { name: 'target', type: 'address' },
      { name: 'selector', type: 'bytes4' },
      { name: 'maxGasLimit', type: 'uint64' },
      { name: 'maxFeePerGas', type: 'uint256' },
      { name: 'nonce', type: 'uint256' },
      { name: 'callDataHash', type: 'bytes32' },
    ],
  };

  async function makeVoucher(sender, nonce) {
    const value = {
      sender,
      target: REFERENCE_APP,
      selector: RUN_SELECTOR,
      maxGasLimit: VOUCHER_MAX_GAS,
      maxFeePerGas: MAX_FEE,
      nonce,
      callDataHash,
    };
    const signature = await deployer.signTypedData(domain, types, value);
    const sig = ethers.Signature.from(signature);
    const payerData = ethers.solidityPacked(
      ['address', 'address', 'bytes4', 'uint64', 'uint256', 'uint256', 'bytes32', 'bytes32', 'bytes32', 'uint8'],
      [sender, REFERENCE_APP, RUN_SELECTOR, VOUCHER_MAX_GAS, MAX_FEE, nonce, callDataHash, sig.r, sig.s, sig.v]
    );
    if (ethers.dataLength(payerData) !== 213) throw new Error('unexpected payerData length ' + ethers.dataLength(payerData));
    return {
      sender,
      nonce: nonce.toString(),
      maxGasLimit: VOUCHER_MAX_GAS.toString(),
      maxFeePerGasWei: MAX_FEE.toString(),
      callDataHash,
      signature,
      payerData,
    };
  }

  const voucherA1 = await makeVoucher(accountA.address, 1n);
  const voucherA2 = await makeVoucher(accountA.address, 2n); // unused: used by C in the spoof case
  const voucherB1 = await makeVoucher(accountB.address, 1n);

  async function snapshot() {
    const block = await provider.getBlockNumber();
    const blk = '0x' + block.toString(16);
    const one = async (w) => ({
      address: w.address,
      balanceWei: (await provider.getBalance(w.address, blk)).toString(),
      nonce: await provider.getTransactionCount(w.address, blk),
      remainingBudgetWei: (await sponsor.remainingBudgetWei(w.address, { blockTag: blk })).toString(),
    });
    return {
      block,
      A: await one(accountA),
      B: await one(accountB),
      C: await one(accountC),
      voucherUsed: {
        A1: await sponsor.voucherUsed(accountA.address, 1n, { blockTag: blk }),
        A2: await sponsor.voucherUsed(accountA.address, 2n, { blockTag: blk }),
        B1: await sponsor.voucherUsed(accountB.address, 1n, { blockTag: blk }),
        C2: await sponsor.voucherUsed(accountC.address, 2n, { blockTag: blk }),
      },
      registryLockedWei: (await registry.lockedBalanceOf(sponsorAddress, { blockTag: blk })).toString(),
    };
  }

  function receiptJson(r) {
    if (!r) return null;
    return {
      hash: r.hash,
      blockNumber: r.blockNumber,
      blockHash: r.blockHash,
      transactionIndex: r.index ?? r.transactionIndex ?? null,
      from: r.from,
      to: r.to,
      status: r.status,
      gasUsed: r.gasUsed.toString(),
      cumulativeGasUsed: r.cumulativeGasUsed?.toString() ?? null,
      effectiveGasPriceWei: r.gasPrice?.toString() ?? null,
      contractAddress: r.contractAddress,
      logs: (r.logs || []).map((l) => ({ address: l.address, topics: l.topics, data: l.data, index: l.index })),
    };
  }

  const cases = [];

  async function runCase({ id, label, slot, sender, voucher, approved }) {
    const before = await snapshot();
    const nonce = await provider.getTransactionCount(sender.address, 'pending');
    const tx = {
      chainId: CHAIN_ID,
      nonce,
      maxPriorityFeePerGas: 0n,
      maxFeePerGas: MAX_FEE,
      gasLimit: TX_GAS_LIMIT,
      to: REFERENCE_APP,
      value: 0n,
      data: runData,
      accessList: [],
      payer: sponsorAddress,
      payerData: voucher.payerData,
    };
    const signed = signSponsoredTransaction(sender, tx);
    const decoded = decodeSponsoredTransaction(signed.raw);

    let hash = null;
    let receipt = null;
    let error = null;
    try {
      hash = await provider.send('eth_sendRawTransaction', [signed.raw]);
      receipt = await provider.waitForTransaction(hash, 1, 120_000);
    } catch (e) {
      error = String(e?.error?.message || e?.shortMessage || e?.message || e).slice(0, 400);
    }
    const after = await snapshot();

    const sponsoredLogs = [];
    if (receipt) {
      for (const log of receipt.logs || []) {
        if (log.address.toLowerCase() === sponsorAddress.toLowerCase() && log.topics[0] === SPONSORED_TOPIC) {
          const parsed = new ethers.Interface(abi).parseLog(log);
          sponsoredLogs.push({
            sender: parsed.args.sender,
            target: parsed.args.target,
            selector: parsed.args.selector,
            nonce: parsed.args.nonce.toString(),
            reservedWei: parsed.args.reservedWei.toString(),
            remainingWei: parsed.args.remainingWei.toString(),
            voucherNonce: parsed.args.voucherNonce.toString(),
            voucherChecked: parsed.args.voucherChecked,
          });
        }
      }
    }

    const item = {
      id,
      label,
      slot,
      sender: sender.address,
      expectedApproved: approved,
      txHash: hash || signed.hash,
      explorer: hash ? explorerTx(hash) : null,
      included: !!receipt,
      error,
      voucherPayerData: voucher.payerData,
      voucherNonce: voucher.nonce,
      rawTx: signed.raw,
      decodedTx: {
        type: '0x53',
        hash: decoded.hash,
        sender: decoded.sender,
        payer: decoded.payer,
        nonce: decoded.nonce.toString(),
        gasLimit: decoded.gasLimit.toString(),
        maxFeePerGas: decoded.maxFeePerGas.toString(),
        to: decoded.to,
        value: decoded.value.toString(),
        data: decoded.data,
        payerData: decoded.payerData,
        upfrontMaxCostWei: decoded.upfrontMaxCostWei.toString(),
      },
      receipt: receiptJson(receipt),
      sponsoredLogs,
      before,
      after,
    };
    cases.push(item);
    console.log(
      JSON.stringify(
        {
          case: id,
          status: item.receipt?.status ?? null,
          block: item.receipt?.blockNumber ?? null,
          txHash: item.txHash,
          senderBalanceDelta: (BigInt(after[slot].balanceWei) - BigInt(before[slot].balanceWei)).toString(),
          quotaDelta: (BigInt(after[slot].remainingBudgetWei) - BigInt(before[slot].remainingBudgetWei)).toString(),
          sponsoredLogs: sponsoredLogs.length,
          error,
        },
        null,
        2
      )
    );
    return item;
  }

  const aValid = await runCase({
    id: 'A-valid-voucher',
    label: 'A + valid EIP-712 voucher (nonce 1)',
    slot: 'A',
    sender: accountA,
    voucher: voucherA1,
    approved: true,
  });
  const cSpoof = await runCase({
    id: 'C-spoofed-voucher',
    label: "C + A's unused voucher (nonce 2, sender mismatch)",
    slot: 'C',
    sender: accountC,
    voucher: voucherA2,
    approved: false,
  });
  const aReplay = await runCase({
    id: 'A-replayed-voucher',
    label: 'A + replayed voucher (nonce 1)',
    slot: 'A',
    sender: accountA,
    voucher: voucherA1,
    approved: false,
  });
  const bControl = await runCase({
    id: 'B-control-valid-voucher',
    label: 'B + valid EIP-712 voucher (nonce 1, control)',
    slot: 'B',
    sender: accountB,
    voucher: voucherB1,
    approved: true,
  });

  const reserve = TX_GAS_LIMIT * MAX_FEE;
  const feeOf = (c) => (c.receipt ? BigInt(c.receipt.gasUsed) * BigInt(c.receipt.effectiveGasPriceWei) : null);
  const vaultDown = (c) => BigInt(c.before.registryLockedWei) - BigInt(c.after.registryLockedWei);
  const senderDown = (c) => BigInt(c.before[c.slot].balanceWei) - BigInt(c.after[c.slot].balanceWei);
  const quotaDown = (c) => BigInt(c.before[c.slot].remainingBudgetWei) - BigInt(c.after[c.slot].remainingBudgetWei);
  const eventOk = (c) =>
    c.sponsoredLogs.length === 1 &&
    c.sponsoredLogs[0].sender.toLowerCase() === c.sender.toLowerCase() &&
    c.sponsoredLogs[0].target.toLowerCase() === REFERENCE_APP.toLowerCase() &&
    c.sponsoredLogs[0].selector.toLowerCase() === RUN_SELECTOR.toLowerCase() &&
    c.sponsoredLogs[0].reservedWei === reserve.toString() &&
    c.sponsoredLogs[0].remainingWei === (BigInt(c.before[c.slot].remainingBudgetWei) - reserve).toString() &&
    c.sponsoredLogs[0].voucherChecked === true;

  const checks = {
    aApproved: aValid.receipt?.status === 1 && eventOk(aValid) && aValid.decodedTx.sender === accountA.address,
    aQuotaReservedExactly: quotaDown(aValid) === reserve,
    aPaidNoGas: senderDown(aValid) === 0n,
    aSponsorPaid: vaultDown(aValid) === feeOf(aValid),
    aVoucherMarkedUsed: aValid.after.voucherUsed.A1 === true,
    cHadBudgetBefore: BigInt(cSpoof.before.C.remainingBudgetWei) >= reserve,
    cDeclined: cSpoof.receipt?.status === 0 && cSpoof.sponsoredLogs.length === 0,
    cPaidOwnGas: senderDown(cSpoof) === feeOf(cSpoof) && senderDown(cSpoof) > 0n,
    cBudgetUntouched: quotaDown(cSpoof) === 0n,
    cDidNotTouchA: BigInt(cSpoof.after.A.remainingBudgetWei) === BigInt(cSpoof.before.A.remainingBudgetWei),
    cDidNotConsumeVoucher: cSpoof.after.voucherUsed.A2 === false && cSpoof.after.voucherUsed.C2 === false,
    cSponsorVaultUntouched: vaultDown(cSpoof) === 0n,
    aReplayDeclined: aReplay.receipt?.status === 0 && aReplay.sponsoredLogs.length === 0,
    aReplayPaidOwnGas: senderDown(aReplay) === feeOf(aReplay) && senderDown(aReplay) > 0n,
    aReplayBudgetUntouched: quotaDown(aReplay) === 0n,
    aReplayVaultUntouched: vaultDown(aReplay) === 0n,
    bApproved: bControl.receipt?.status === 1 && eventOk(bControl) && bControl.decodedTx.sender === accountB.address,
    bQuotaReservedExactly: quotaDown(bControl) === reserve,
    bPaidNoGas: senderDown(bControl) === 0n,
    bSponsorPaid: vaultDown(bControl) === feeOf(bControl),
    bVoucherMarkedUsed: bControl.after.voucherUsed.B1 === true,
  };
  const allPassed = Object.values(checks).every(Boolean);

  const evidence = {
    generatedAt: new Date().toISOString(),
    network: 'Pharos Atlantic Testnet',
    chainId: Number(CHAIN_ID),
    sponsor: sponsorAddress,
    sponsorDeployTx: dep.deployTxHash,
    referenceApp: REFERENCE_APP,
    runSelector: RUN_SELECTOR,
    callDataHash,
    registry: REGISTRY,
    authorizer: deployer.address,
    vouchers: { A1: voucherA1, A2: voucherA2, B1: voucherB1 },
    txGasLimit: TX_GAS_LIMIT.toString(),
    txMaxFeePerGasWei: MAX_FEE.toString(),
    expectedReserveWei: reserve.toString(),
    cases,
    checks,
    allPassed,
  };
  writeJson('evidence/live-sponsor-evidence.json', evidence);

  console.log(
    JSON.stringify(
      {
        status: allPassed ? 'LIVE_DEMO_PASSED' : 'LIVE_DEMO_CHECK_FAILED',
        checks,
        allPassed,
        sponsor: sponsorAddress,
        evidenceFile: 'evidence/live-sponsor-evidence.json',
      },
      null,
      2
    )
  );
  if (!allPassed) process.exit(1);
}

main().catch((e) => {
  console.error('LIVE DEMO FAILED:', String(e?.shortMessage || e?.message || e).slice(0, 500));
  process.exit(1);
});
