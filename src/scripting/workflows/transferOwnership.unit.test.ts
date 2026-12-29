import { describe, expect, it } from 'vitest';
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  keccak256,
  pad,
  parseAbi,
  parseTransaction,
  toHex,
  zeroAddress,
} from 'viem';
import { arbitrum } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { execute } from './transferOwnership';
import { upgradeExecutorABI } from '../../contracts/UpgradeExecutor';

const addr = (n: number) => pad(toHex(n), { size: 20 });
const token = addr(0x77);
const inbox = addr(0x55);

const erc20Abi = parseAbi(['function decimals() view returns (uint8)']);
const createRetryableTicketErc20Abi = parseAbi([
  'function createRetryableTicket(address to, uint256 l2CallValue, uint256 maxSubmissionCost, address excessFeeRefundAddress, address callValueRefundAddress, uint256 gasLimit, uint256 maxFeePerGas, uint256 tokenTotalFeeAmount, bytes data) returns (uint256)',
]);
const createRetryableTicketEthAbi = parseAbi([
  'function createRetryableTicket(address to, uint256 l2CallValue, uint256 maxSubmissionCost, address excessFeeRefundAddress, address callValueRefundAddress, uint256 gasLimit, uint256 maxFeePerGas, bytes data) payable returns (uint256)',
]);

async function runTransferOwnership({
  nativeToken,
  decimals,
}: {
  nativeToken: `0x${string}`;
  decimals?: number;
}) {
  const rawTxs: `0x${string}`[] = [];
  let hasRole = false;

  const publicClient = createPublicClient({
    chain: arbitrum,
    transport: custom({
      async request({ method, params }: { method: string; params?: unknown[] }) {
        if (method === 'eth_chainId') return toHex(arbitrum.id);
        if (method === 'eth_gasPrice' || method === 'eth_maxPriorityFeePerGas') {
          return toHex(100_000_000);
        }
        if (method === 'eth_getTransactionCount') return toHex(rawTxs.length);
        if (method === 'eth_estimateGas') return toHex(200_000);
        if (method === 'eth_blockNumber') return toHex(10);
        if (method === 'eth_getBlockByNumber') {
          return {
            baseFeePerGas: toHex(100_000_000),
            number: toHex(10),
            timestamp: '0x1',
            gasLimit: '0x1',
            gasUsed: '0x1',
            difficulty: '0x0',
            size: '0x1',
            transactions: [],
          };
        }
        if (method === 'eth_call') {
          const callParams = (params as [{ to: string; data: string }])[0];
          const selector = callParams.data.slice(0, 10);
          if (decimals !== undefined && callParams.to.toLowerCase() === token) {
            return encodeFunctionResult({
              abi: erc20Abi,
              functionName: 'decimals',
              result: decimals,
            });
          }
          // hasRole(bytes32,address)
          if (selector === '0x91d14854') return pad(toHex(hasRole ? 1 : 0), { size: 32 });
          return pad('0x0', { size: 32 });
        }
        if (method === 'eth_sendRawTransaction') {
          const raw = (params as [`0x${string}`])[0];
          rawTxs.push(raw);
          if (rawTxs.length === 5) hasRole = true;
          return keccak256(raw);
        }
        if (method === 'eth_getTransactionReceipt') {
          return {
            transactionHash: (params as [string])[0],
            blockNumber: toHex(1),
            status: '0x1',
            logs: [],
            gasUsed: '0x1',
            cumulativeGasUsed: '0x1',
            effectiveGasPrice: '0x1',
            transactionIndex: '0x0',
            type: '0x2',
          };
        }
        if (method === 'eth_getTransactionByHash') {
          return {
            hash: (params as [string])[0],
            blockNumber: toHex(1),
            value: '0x0',
            gas: '0x1',
            nonce: '0x0',
            type: '0x2',
            transactionIndex: '0x0',
            chainId: toHex(arbitrum.id),
          };
        }
        throw new Error(`Unexpected RPC call: ${method}`);
      },
    }),
  });

  await execute({
    publicClient,
    account: privateKeyToAccount(pad('0x1', { size: 32 })),
    upgradeExecutorAddress: addr(1),
    newOwnerAddress: addr(2),
    inboxAddress: inbox,
    childUpgradeExecutorAddress: addr(3),
    childChainId: 999,
    nativeToken,
    maxGasPrice: 100_000_000n,
    refundAddress: addr(2),
  });

  return [rawTxs[1], rawTxs[4]];
}

describe('transferOwnership', () => {
  it('scales tokenTotalFeeAmount for 18-decimal custom gas tokens', async () => {
    const retryableTxs = await runTransferOwnership({ nativeToken: token, decimals: 18 });
    const fees = retryableTxs.map((raw) => {
      const outer = decodeFunctionData({
        abi: upgradeExecutorABI,
        data: parseTransaction(raw).data!,
      });
      return decodeFunctionData({
        abi: createRetryableTicketErc20Abi,
        data: (outer.args as [string, `0x${string}`])[1],
      }).args[7];
    });
    expect(fees).toEqual([15_000_000_000_000n, 15_000_000_000_000n]);
  });

  it('scales tokenTotalFeeAmount for 6-decimal custom gas tokens', async () => {
    const retryableTxs = await runTransferOwnership({ nativeToken: token, decimals: 6 });
    const fees = retryableTxs.map((raw) => {
      const outer = decodeFunctionData({
        abi: upgradeExecutorABI,
        data: parseTransaction(raw).data!,
      });
      return decodeFunctionData({
        abi: createRetryableTicketErc20Abi,
        data: (outer.args as [string, `0x${string}`])[1],
      }).args[7];
    });
    expect(fees).toEqual([15n, 15n]);
  });

  it('scales tokenTotalFeeAmount for 20-decimal custom gas tokens', async () => {
    const retryableTxs = await runTransferOwnership({ nativeToken: token, decimals: 20 });
    const fees = retryableTxs.map((raw) => {
      const outer = decodeFunctionData({
        abi: upgradeExecutorABI,
        data: parseTransaction(raw).data!,
      });
      return decodeFunctionData({
        abi: createRetryableTicketErc20Abi,
        data: (outer.args as [string, `0x${string}`])[1],
      }).args[7];
    });
    expect(fees).toEqual([1_500_000_000_000_000n, 1_500_000_000_000_000n]);
  });

  it('sends ETH value without ERC-20 scaling when nativeToken is zeroAddress', async () => {
    const retryableTxs = await runTransferOwnership({ nativeToken: zeroAddress });
    const values = retryableTxs.map((raw) => {
      const tx = parseTransaction(raw);
      const outer = decodeFunctionData({
        abi: upgradeExecutorABI,
        data: tx.data!,
      });
      // Ensure it decodes with the 8-arg ETH ABI
      const inner = decodeFunctionData({
        abi: createRetryableTicketEthAbi,
        data: (outer.args as [string, `0x${string}`])[1],
      });
      expect(inner.functionName).toBe('createRetryableTicket');
      return tx.value;
    });
    expect(values).toEqual([15_000_000_000_000n, 15_000_000_000_000n]);
  });
});
