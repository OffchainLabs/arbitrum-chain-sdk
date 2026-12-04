import {
  Abi,
  Address,
  Hex,
  PublicActions,
  WalletClient,
  encodeFunctionData,
  getAddress,
} from 'viem';

export type DeployArtifact = { abi: unknown; bytecode: string };

export type DeployClient = WalletClient & PublicActions;

export type DeployContext = { client: DeployClient; label: string };

// Serialize nonce selection and submission across clients for the same chain and signer.
const accountSends = new Map<string, Promise<Hex>>();

async function sendWithReceipt(ctx: DeployContext, name: string, send: () => Promise<Hex>) {
  const chainId = ctx.client.chain?.id ?? (await ctx.client.getChainId());
  const key = `${chainId}:${ctx.client.account!.address.toLowerCase()}`;
  const queued = Promise.resolve(accountSends.get(key))
    .catch(() => undefined)
    .then(send);
  accountSends.set(key, queued);
  let hash: Hex;
  try {
    hash = await queued;
  } finally {
    if (accountSends.get(key) === queued) accountSends.delete(key);
  }

  let changed = false;
  const receipt = await ctx.client.waitForTransactionReceipt({
    hash,
    onReplaced({ replacedTransaction, transaction }) {
      changed =
        replacedTransaction.to?.toLowerCase() !== transaction.to?.toLowerCase() ||
        replacedTransaction.value !== transaction.value ||
        replacedTransaction.input !== transaction.input;
    },
  });
  if (changed) {
    throw new Error(
      `${ctx.label}: ${name} transaction ${hash} was replaced by ${receipt.transactionHash} with different execution data`,
    );
  }
  if (receipt.status === 'reverted') {
    throw new Error(`${ctx.label}: ${name} transaction ${receipt.transactionHash} reverted`);
  }
  return receipt;
}

export async function deployContractChecked(
  ctx: DeployContext,
  name: string,
  artifact: DeployArtifact,
  args?: readonly unknown[],
): Promise<{ address: Address; transactionHash: Hex }> {
  const receipt = await sendWithReceipt(ctx, name, () =>
    ctx.client.deployContract({
      abi: artifact.abi as Abi,
      account: ctx.client.account!,
      chain: ctx.client.chain,
      bytecode: artifact.bytecode as Hex,
      ...(args ? { args } : {}),
    }),
  );
  if (!receipt.contractAddress) {
    throw new Error(
      `${ctx.label}: ${name} transaction ${receipt.transactionHash} returned no contract address`,
    );
  }
  return { address: getAddress(receipt.contractAddress), transactionHash: receipt.transactionHash };
}

export async function sendAndWait(
  ctx: DeployContext,
  name: string,
  call: { address: Address; abi: Abi; functionName: string; args: readonly unknown[] },
): Promise<void> {
  const data = encodeFunctionData({
    abi: call.abi,
    functionName: call.functionName,
    args: call.args,
  });
  await sendWithReceipt(ctx, name, () =>
    ctx.client.sendTransaction({
      account: ctx.client.account!,
      chain: ctx.client.chain,
      to: call.address,
      data,
    }),
  );
}
