// SPDX-License-Identifier: Apache-2.0
// Live demonstration against the deployed VoucherQuotaSponsor on Pharos Atlantic:
//   1. Account A + valid EIP-712 voucher  -> approved, sponsor pays gas, quota reserved
//   2. Account C + A's voucher            -> declined (sender mismatch), C pays gas
//   3. Account A + replayed voucher       -> declined (nonce used), A pays gas
import { ethers } from 'ethers';
import { signSponsoredTransaction, decodeSponsoredTransaction } from './lib/sponsored_tx.js';
import {
  artifact,
  CHAIN_ID,
  explorerTx,
  fmt,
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
const VOUCHER_NONCE = 1n;
const RUN = new ethers.Interface(['function run(uint256)']);

const REGISTRY_ABI = ['function lockedBalanceOf(address) view returns (uint256)'];

async function main() {
  const env = loadEnv();
  const provider = walletFor(env, 'PRIVATE_KEY_DEPLOYER').provider;
  const deployer = walletFor(env, 'PRIVATE_KEY_DEPLOYER');
  const accountA = walletFor(env, 'PRIVATE_KEY_A');
  const accountC = walletFor(env, 'PRIVATE_KEY_C');
  const dep = readDeployment();
  const { abi } = artifact();
  const sponsorAddress = dep.address;
  const sponsor = new ethers.Contract(sponsorAddress, abi, provider);
  const registry = new ethers.Contract(REGISTRY, REGISTRY_ABI, provider);

  // --- EIP-712 voucher for Account A (signed by the deployer = authorizer) ---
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
    ],
  };
  const voucher = {
    sender: accountA.address,
    target: REFERENCE_APP,
    selector: RUN_SELECTOR,
    maxGasLimit: VOUCHER_MAX_GAS,
    maxFeePerGas: MAX_FEE,
    nonce: VOUCHER_NONCE,
  };
  const sigHex = await deployer.signTypedData(domain, types, voucher);
  const sig = ethers.Signature.from(sigHex);
  const payerData = ethers.solidityPacked(
    ['address', 'address', 'bytes4', 'uint64', 'uint256', 'uint256', 'bytes32', 'bytes32', 'uint8'],
    [voucher.sender, voucher.target, voucher.selector, voucher.maxGasLimit, voucher.maxFeePerGas, voucher.nonce, sig.r, sig.s, sig.v]
  );
  if (ethers.dataLength(payerData) !== 181) throw new Error('unexpected payerData length ' + ethers.dataLength(payerData));

  const runData = RUN.encodeFunctionData('run', [1n]);
  if (runData.slice(0, 10).toLowerCase() !== RUN_SELECTOR.toLowerCase()) throw new Error('selector mismatch');

  const SPONSORED_TOPIC = ethers.id('Sponsored(address,address,bytes4,uint64,uint256,uint256,uint256,bool)');

  async function snapshot() {
    const block = await provider.getBlockNumber();
    return {
      block,
      accountA: {
        address: accountA.address,
        balanceWei: (await provider.getBalance(accountA.address)).toString(),
        nonce: await provider.getTransactionCount(accountA.address, 'latest'),
        remainingBudgetWei: (await sponsor.remainingBudgetWei(accountA.address)).toString(),
        voucherUsed1: await sponsor.voucherUsed(accountA.address, VOUCHER_NONCE),
      },
      accountC: {
        address: accountC.address,
        balanceWei: (await provider.getBalance(accountC.address)).toString(),
        nonce: await provider.getTransactionCount(accountC.address, 'latest'),
        remainingBudgetWei: (await sponsor.remainingBudgetWei(accountC.address)).toString(),
      },
      sponsor: {
        registryLockedWei: (await registry.lockedBalanceOf(sponsorAddress)).toString(),
      },
    };
  }

  const cases = [];

  async function runCase(id, sender, label, expectation) {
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
      payerData,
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
      expectation,
      sender: sender.address,
      txHash: hash || signed.hash,
      explorer: hash ? explorerTx(hash) : null,
      included: !!receipt,
      error,
      receipt: receipt
        ? {
            status: receipt.status,
            blockNumber: receipt.blockNumber,
            gasUsed: receipt.gasUsed.toString(),
            effectiveGasPriceWei: receipt.gasPrice?.toString() ?? null,
            logCount: (receipt.logs || []).length,
          }
        : null,
      decodedTx: {
        type: '0x53',
        nonce: decoded.nonce.toString(),
        gasLimit: decoded.gasLimit.toString(),
        maxFeePerGas: decoded.maxFeePerGas.toString(),
        payer: decoded.payer,
        payerDataLength: ethers.dataLength(decoded.payerData),
        upfrontMaxCostWei: decoded.upfrontMaxCostWei.toString(),
      },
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
          senderBalanceDelta: (
            BigInt(after.accountA.balanceWei) - BigInt(before.accountA.balanceWei)
          ).toString(),
          sponsoredLogs: sponsoredLogs.length,
          error,
        },
        null,
        2
      )
    );
    return item;
  }

  const aValid = await runCase('A-valid-voucher', accountA, 'A + valid EIP-712 voucher', 'APPROVED (status 0x1)');
  const cSpoof = await runCase('C-spoofed-voucher', accountC, 'C + A voucher (sender mismatch)', 'DECLINED (status 0x0)');
  const aReplay = await runCase('A-replayed-voucher', accountA, 'A + replayed voucher nonce', 'DECLINED (status 0x0)');

  // Derived checks for a compact verdict.
  const reserve = TX_GAS_LIMIT * MAX_FEE;
  const checks = {
    aApproved: aValid.receipt?.status === 1 && aValid.sponsoredLogs.length === 1,
    aQuotaReservedExactly:
      BigInt(aValid.after.accountA.remainingBudgetWei) === BigInt(aValid.before.accountA.remainingBudgetWei) - reserve,
    aPaidNoGas: BigInt(aValid.after.accountA.balanceWei) === BigInt(aValid.before.accountA.balanceWei),
    aVoucherMarkedUsed: aValid.after.accountA.voucherUsed1 === true,
    cDeclined: cSpoof.receipt?.status === 0 && cSpoof.sponsoredLogs.length === 0,
    cPaidOwnGas: BigInt(cSpoof.after.accountC.balanceWei) < BigInt(cSpoof.before.accountC.balanceWei),
    cDidNotTouchABudget:
      BigInt(cSpoof.after.accountA.remainingBudgetWei) === BigInt(cSpoof.before.accountA.remainingBudgetWei),
    aReplayDeclined: aReplay.receipt?.status === 0 && aReplay.sponsoredLogs.length === 0,
    aReplayPaidOwnGas: BigInt(aReplay.after.accountA.balanceWei) < BigInt(aReplay.before.accountA.balanceWei),
    aReplayDidNotTouchBudget:
      BigInt(aReplay.after.accountA.remainingBudgetWei) === BigInt(aReplay.before.accountA.remainingBudgetWei),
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
    registry: REGISTRY,
    authorizer: deployer.address,
    voucher: {
      sender: voucher.sender,
      target: voucher.target,
      selector: voucher.selector,
      maxGasLimit: voucher.maxGasLimit.toString(),
      maxFeePerGasWei: voucher.maxFeePerGas.toString(),
      nonce: voucher.nonce.toString(),
      payerDataLength: ethers.dataLength(payerData),
      payerData,
      signature: sigHex,
    },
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
        sponsorQuotaBefore: fmt(BigInt(aValid.before.accountA.remainingBudgetWei)),
        sponsorQuotaAfterValid: fmt(BigInt(aValid.after.accountA.remainingBudgetWei)),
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
