import { Hex, formatTransaction, formatTransactionReceipt, zeroAddress } from 'viem';
import { foundry } from 'viem/chains';
import { describe, expect, it, vi } from 'vitest';

import { DeployClient, deployContractChecked } from './deployContract';

const originalHash = `0x${'11'.repeat(32)}` as Hex;
const minedHash = `0x${'22'.repeat(32)}` as Hex;
const contractAddress = '0x1111111111111111111111111111111111111111';

function deployment() {
  const wait = vi.fn<DeployClient['waitForTransactionReceipt']>();
  const client = {
    chain: foundry,
    account: { address: zeroAddress },
    deployContract: vi.fn().mockResolvedValue(originalHash),
    waitForTransactionReceipt: wait,
  };
  const ctx = { client: client as unknown as DeployClient, label: 'test' };
  return {
    wait,
    deploy: () => deployContractChecked(ctx, 'contract', { abi: [], bytecode: '0x01' }),
  };
}

describe('deployment receipts', () => {
  it.each([
    { input: '0x01', same: true },
    { input: '0x02', same: false },
  ] as const)(
    'checks the execution data of a replacement with input $input',
    async ({ input, same }) => {
      const { wait, deploy } = deployment();
      const original = formatTransaction({ value: '0x0', input: '0x01' });
      const receipt = formatTransactionReceipt({
        transactionHash: minedHash,
        status: '0x1',
        contractAddress,
      });
      wait.mockImplementationOnce(async ({ onReplaced }) => {
        onReplaced?.({
          reason: 'repriced',
          replacedTransaction: original,
          transaction: { ...original, input },
          transactionReceipt: receipt,
        });
        return receipt;
      });

      if (same) {
        await expect(deploy()).resolves.toEqual({
          address: contractAddress,
          transactionHash: minedHash,
        });
      } else {
        await expect(deploy()).rejects.toThrow('with different execution data');
      }
    },
  );

  it('preserves the receipt RPC error', async () => {
    const { wait, deploy } = deployment();
    const error = new Error('RPC unavailable');
    wait.mockRejectedValueOnce(error);

    await expect(deploy()).rejects.toBe(error);
  });
});
