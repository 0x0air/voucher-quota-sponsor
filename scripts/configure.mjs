// SPDX-License-Identifier: Apache-2.0
// Configures the deployed sponsor: allowlist ReferenceApp.run, cap gas price, lock the water level,
// and grant Account A a small budget for the live demonstration.
import { ethers } from 'ethers';
import {
  artifact,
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

const MAX_FEE_PER_GAS = 10_000_000_000n; // 10 gwei
const LOCK_TARGET = ethers.parseEther('300'); // 300 PHRS; water level at 10 gwei is ~200
const BUDGET_A = ethers.parseEther('0.005'); // 5 sponsored run(1) calls at 100k gas * 10 gwei

const REGISTRY_ABI = [
  'function maxGasPriceOf(address) view returns (uint256)',
  'function lockedBalanceOf(address) view returns (uint256)',
  'function withdrawalOf(address) view returns (uint256,uint256)',
];

async function send(label, txPromise, log) {
  const tx = await txPromise;
  const receipt = await tx.wait();
  log.push({ step: label, txHash: tx.hash, blockNumber: receipt.blockNumber, gasUsed: receipt.gasUsed.toString() });
  return receipt;
}

async function main() {
  const env = loadEnv();
  const deployer = walletFor(env, 'PRIVATE_KEY_DEPLOYER');
  const accountA = walletFor(env, 'PRIVATE_KEY_A');
  const dep = readDeployment();
  const { abi } = artifact();
  const sponsor = new ethers.Contract(dep.address, abi, deployer);
  const registry = new ethers.Contract(REGISTRY, REGISTRY_ABI, deployer);

  const log = [];

  if (!(await sponsor.allowedSelectorFor(REFERENCE_APP, RUN_SELECTOR))) {
    await send('setTargetSelector(ReferenceApp, run)', sponsor.setTargetSelector(REFERENCE_APP, RUN_SELECTOR, true), log);
  }

  const cap = await registry.maxGasPriceOf(dep.address);
  if (cap !== MAX_FEE_PER_GAS) {
    await send('setVaultMaxGasPrice(10 gwei)', sponsor.setVaultMaxGasPrice(MAX_FEE_PER_GAS), log);
  }

  const locked = await registry.lockedBalanceOf(dep.address);
  if (locked < LOCK_TARGET) {
    await send('fundAndLock(300 PHRS)', sponsor.fundAndLock({ value: LOCK_TARGET - locked }), log);
  }

  if (!(await sponsor.granted(accountA.address))) {
    await send('grantBudget(A, 0.005 PHRS)', sponsor.grantBudget(accountA.address, BUDGET_A), log);
  }

  const state = {
    sponsor: dep.address,
    paused: await sponsor.paused(),
    voucherRequired: await sponsor.voucherRequired(),
    maxGasLimitPerTx: (await sponsor.maxGasLimitPerTx()).toString(),
    maxFeePerGasCapWei: (await sponsor.maxFeePerGasCap()).toString(),
    allowedRunSelector: await sponsor.allowedSelectorFor(REFERENCE_APP, RUN_SELECTOR),
    registryMaxGasPriceWei: (await registry.maxGasPriceOf(dep.address)).toString(),
    registryLockedWei: (await registry.lockedBalanceOf(dep.address)).toString(),
    registryLockedPhrs: fmt(await registry.lockedBalanceOf(dep.address)),
    accountA: accountA.address,
    accountAGranted: await sponsor.granted(accountA.address),
    accountARemainingWei: (await sponsor.remainingBudgetWei(accountA.address)).toString(),
    accountARemainingPhrs: fmt(await sponsor.remainingBudgetWei(accountA.address)),
  };
  writeJson('deployments/atlantic-config.json', { configuredAt: new Date().toISOString(), transactions: log, state });

  console.log(JSON.stringify({ status: 'CONFIGURED', transactions: log, state, explorer: log.map((t) => explorerTx(t.txHash)) }, null, 2));
}

main().catch((e) => {
  console.error('CONFIGURE FAILED:', String(e?.shortMessage || e?.message || e).slice(0, 500));
  process.exit(1);
});
