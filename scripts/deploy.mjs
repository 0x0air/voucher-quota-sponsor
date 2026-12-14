// SPDX-License-Identifier: Apache-2.0
// Deploys VoucherQuotaSponsor to Pharos Atlantic Testnet.
import { ethers } from 'ethers';
import {
  artifact,
  CHAIN_ID,
  explorerTx,
  loadEnv,
  REGISTRY,
  walletFor,
  writeJson,
} from './lib/common.mjs';

const MAX_GAS_LIMIT = 200_000n;
const MAX_FEE_PER_GAS = 10_000_000_000n; // 10 gwei

async function main() {
  const env = loadEnv();
  const deployer = walletFor(env, 'PRIVATE_KEY_DEPLOYER');
  const net = await deployer.provider.getNetwork();
  if (net.chainId !== CHAIN_ID) throw new Error('unexpected chainId ' + net.chainId);

  const { abi, bytecode } = artifact();
  const factory = new ethers.ContractFactory(abi, bytecode.object, deployer);
  const owner = deployer.address;
  const authorizer = deployer.address;

  const contract = await factory.deploy(REGISTRY, owner, authorizer, MAX_GAS_LIMIT, MAX_FEE_PER_GAS);
  const deployTx = contract.deploymentTransaction();
  await contract.waitForDeployment();
  const receipt = await deployTx.wait();

  const address = await contract.getAddress();
  const record = {
    network: 'Pharos Atlantic Testnet',
    chainId: Number(CHAIN_ID),
    address,
    deployer: owner,
    authorizer,
    registry: REGISTRY,
    maxGasLimitPerTx: MAX_GAS_LIMIT.toString(),
    maxFeePerGasCapWei: MAX_FEE_PER_GAS.toString(),
    maxFeePerGasCapGwei: ethers.formatUnits(MAX_FEE_PER_GAS, 'gwei'),
    deployTxHash: deployTx.hash,
    blockNumber: receipt.blockNumber,
    gasUsed: receipt.gasUsed.toString(),
    deployedAt: new Date().toISOString(),
  };
  writeJson('deployments/atlantic.json', record);

  console.log(
    JSON.stringify(
      {
        status: 'DEPLOYED',
        address,
        deployer: owner,
        deployTxHash: deployTx.hash,
        explorer: explorerTx(deployTx.hash),
        blockNumber: receipt.blockNumber,
        gasUsed: receipt.gasUsed.toString(),
      },
      null,
      2
    )
  );
}

main().catch((e) => {
  console.error('DEPLOY FAILED:', String(e?.shortMessage || e?.message || e).slice(0, 400));
  process.exit(1);
});
