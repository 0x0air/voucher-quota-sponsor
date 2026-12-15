// SPDX-License-Identifier: Apache-2.0
// Read-only decision matrix: calls the deployed sponsor's willPay via eth_call from different
// senders/contexts and records the exact boolean decision at a stated block. No transaction is sent.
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
  requireKey,
  RUN_SELECTOR,
  writeJson,
} from './lib/common.mjs';

const MAX_FEE = 10_000_000_000n;
const RUN = new ethers.Interface(['function run(uint256)']);

/** JSON-safe PaymentContext tuple: [chainId, sender, nonce, gasLimit, maxFee, effPriority, calls, payerData]. */
function jsonCtx(ctx) {
  return [
    ctx[0].toString(),
    ctx[1],
    ctx[2].toString(),
    ctx[3].toString(),
    ctx[4].toString(),
    ctx[5].toString(),
    ctx[6].map(([to, value, data]) => [to, value.toString(), data]),
    ctx[7],
  ];
}

async function main() {
  const env = loadEnv();
  const provider = getProvider(env);
  await assertChain(provider);
  const dep = readDeployment();
  const { abi } = artifact();
  const iface = new ethers.Interface(abi);
  const sponsor = dep.address;
  const deployer = new ethers.Wallet(requireKey(env, 'PRIVATE_KEY_DEPLOYER'));
  const live = readJson('evidence/live-sponsor-evidence.json');
  const accountA = live.cases.find((c) => c.slot === 'A').sender;
  const accountC = live.cases.find((c) => c.slot === 'C').sender;
  const voucherNonce1 = live.vouchers.A1.payerData;
  const blockNumber = await provider.getBlockNumber();
  const sponsorContract = new ethers.Contract(sponsor, abi, provider);
  const authorizerOnChain = await sponsorContract.authorizer();
  if (authorizerOnChain.toLowerCase() !== deployer.address.toLowerCase()) {
    throw new Error('PRIVATE_KEY_DEPLOYER is not the on-chain authorizer: ' + authorizerOnChain);
  }

  const domain = { name: 'VoucherQuotaSponsor', version: '1', chainId: Number(CHAIN_ID), verifyingContract: sponsor };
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
  async function voucherFor(sender, nonce, callData, maxGas = 150_000n, maxFee = MAX_FEE) {
    const callDataHash = ethers.keccak256(callData);
    const value = {
      sender,
      target: REFERENCE_APP,
      selector: RUN_SELECTOR,
      maxGasLimit: maxGas,
      maxFeePerGas: maxFee,
      nonce,
      callDataHash,
    };
    const sig = ethers.Signature.from(await deployer.signTypedData(domain, types, value));
    return ethers.solidityPacked(
      ['address', 'address', 'bytes4', 'uint64', 'uint256', 'uint256', 'bytes32', 'bytes32', 'bytes32', 'uint8'],
      [sender, REFERENCE_APP, RUN_SELECTOR, maxGas, maxFee, nonce, callDataHash, sig.r, sig.s, sig.v]
    );
  }

  const run1 = RUN.encodeFunctionData('run', [1n]);
  const run2 = RUN.encodeFunctionData('run', [2n]);
  const run0 = RUN.encodeFunctionData('run', [0n]);
  const badSelector = '0xdeadbeef' + '00'.repeat(32);
  const voucherA2Run1 = await voucherFor(accountA, 2n, run1);
  const voucherA3Run0 = await voucherFor(accountA, 3n, run0);

  const mkCtx = (
    sender,
    { data = run1, value = 0n, gasLimit = 100_000n, maxFee = MAX_FEE, eff = 0n, payerData = '0x' } = {}
  ) => [CHAIN_ID, sender, 0n, gasLimit, maxFee, eff, [[REFERENCE_APP, value, data]], payerData];

  const cases = [
    {
      id: 'A-valid-voucher-nonce2',
      from: accountA,
      expect: true,
      note: 'fresh voucher (nonce 2) for run(1), within caps',
      ctx: mkCtx(accountA, { payerData: voucherA2Run1 }),
    },
    {
      id: 'C-uses-A-voucher',
      from: accountC,
      expect: false,
      note: 'C has a 0.005 PHRS budget, so the decline is sender mismatch (voucher.sender=A != C)',
      ctx: mkCtx(accountC, { payerData: voucherA2Run1 }),
    },
    {
      id: 'A-replayed-voucher-nonce1',
      from: accountA,
      expect: false,
      note: 'nonce 1 already consumed on-chain',
      ctx: mkCtx(accountA, { payerData: voucherNonce1 }),
    },
    {
      id: 'A-wrong-calldata-same-selector',
      from: accountA,
      expect: false,
      note: 'voucher signed for run(1); call is run(2) with the same selector -> callDataHash mismatch',
      ctx: mkCtx(accountA, { data: run2, payerData: voucherA2Run1 }),
    },
    {
      id: 'A-wrong-selector',
      from: accountA,
      expect: false,
      note: 'selector 0xdeadbeef not allowlisted',
      ctx: mkCtx(accountA, { data: badSelector, payerData: voucherA2Run1 }),
    },
    {
      id: 'A-nonzero-value',
      from: accountA,
      expect: false,
      note: 'value = 1 wei',
      ctx: mkCtx(accountA, { value: 1n, payerData: voucherA2Run1 }),
    },
    {
      id: 'A-gaslimit-over-policy-cap',
      from: accountA,
      expect: false,
      note: 'gasLimit 200001 > 200000',
      ctx: mkCtx(accountA, { gasLimit: 200_001n, payerData: voucherA2Run1 }),
    },
    {
      id: 'A-maxfee-over-policy-cap',
      from: accountA,
      expect: false,
      note: 'maxFeePerGas 10 gwei + 1',
      ctx: mkCtx(accountA, { maxFee: MAX_FEE + 1n, payerData: voucherA2Run1 }),
    },
    {
      id: 'A-gas-over-voucher-max',
      from: accountA,
      expect: false,
      note: 'gasLimit 150001 > voucher max 150000',
      ctx: mkCtx(accountA, { gasLimit: 150_001n, payerData: voucherA2Run1 }),
    },
    {
      id: 'A-malformed-payerdata',
      from: accountA,
      expect: false,
      note: '212-byte payerData (expected 213)',
      ctx: mkCtx(accountA, { payerData: '0x' + '00'.repeat(212) }),
    },
    {
      id: 'A-run0-with-run1-voucher',
      from: accountA,
      expect: false,
      note: 'run(0) with a voucher signed for run(1) -> callDataHash mismatch blocks the revert-prone call',
      ctx: mkCtx(accountA, { data: run0, payerData: voucherA2Run1 }),
    },
    {
      id: 'A-run0-voucher-for-run0',
      from: accountA,
      expect: true,
      note: 'policy approves when the authorizer explicitly signs run(0); the target revert is a target-level outcome',
      ctx: mkCtx(accountA, { data: run0, payerData: voucherA3Run0 }),
    },
    {
      id: 'A-effective-priority-over-max-fee',
      from: accountA,
      expect: false,
      note: 'effectivePriorityFeePerGas > maxFeePerGas',
      ctx: mkCtx(accountA, { eff: MAX_FEE + 1n, payerData: voucherA2Run1 }),
    },
    {
      id: 'A-zero-gaslimit',
      from: accountA,
      expect: false,
      note: 'gasLimit = 0',
      ctx: mkCtx(accountA, { gasLimit: 0n, payerData: voucherA2Run1 }),
    },
  ];

  const results = [];
  for (const c of cases) {
    const data = iface.encodeFunctionData('willPay', [c.ctx]);
    let result = null;
    let error = null;
    try {
      const ret = await provider.call({ from: c.from, to: sponsor, data }, blockNumber);
      result = iface.decodeFunctionResult('willPay', ret)[0];
    } catch (e) {
      error = String(e?.shortMessage || e?.message || e).slice(0, 200);
    }
    const pass = error === null && result === c.expect;
    results.push({ id: c.id, from: c.from, expect: c.expect, result, pass, note: c.note, error, ctx: jsonCtx(c.ctx) });
    console.log((pass ? 'PASS' : 'FAIL') + ' ' + c.id + ' -> ' + String(result) + (error ? ' ERROR ' + error : ''));
  }

  const allPassed = results.every((r) => r.pass);
  const out = {
    generatedAt: new Date().toISOString(),
    network: 'Pharos Atlantic Testnet',
    chainId: Number(CHAIN_ID),
    sponsor,
    blockNumber,
    method: 'eth_call willPay(PaymentContext) at blockNumber (no state change, no transaction)',
    inputEncoding:
      'cases[].ctx is the exact PaymentContext tuple passed to eth_call: [chainId, sender, nonce, gasLimit, maxFeePerGas, effectivePriorityFeePerGas, [[to, value, data]], payerData] (uints as decimal strings)',
    freshVoucherNonce: 2,
    freshVoucherPayerData: voucherA2Run1,
    run0VoucherPayerData: voucherA3Run0,
    cases: results,
    allPassed,
  };
  writeJson('evidence/decision-matrix.json', out);
  console.log(
    JSON.stringify(
      { status: allPassed ? 'DECISION_MATRIX_PASSED' : 'DECISION_MATRIX_FAILED', blockNumber, allPassed },
      null,
      2
    )
  );
  if (!allPassed) process.exit(1);
}

main().catch((e) => {
  console.error('DECISION MATRIX FAILED:', String(e?.shortMessage || e?.message || e).slice(0, 400));
  process.exit(1);
});
