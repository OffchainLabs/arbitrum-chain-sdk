import { createPublicClient, custom, numberToHex, zeroAddress } from 'viem';
import { foundry } from 'viem/chains';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DeployClient, chunkByGas, sendWave } from './deployContract';

function waveClient() {
  const receipt = vi.fn().mockResolvedValue({ status: '0x1', blockNumber: '0x1' });
  let pendingNonce = 0;
  let blockNumber = 0;
  const publicClient = createPublicClient({
    chain: foundry,
    pollingInterval: 1_000,
    transport: custom(
      {
        async request({ method }) {
          switch (method) {
            case 'eth_blockNumber':
              return numberToHex(++blockNumber);
            case 'eth_getTransactionByHash':
              return { blockNumber: '0x1' };
            case 'eth_getTransactionReceipt':
              return receipt();
            case 'eth_getBlockByNumber':
              return { transactions: [] };
            default:
              throw new Error(`Unexpected RPC method ${method}`);
          }
        },
      },
      { retryCount: 0 },
    ),
  });

  const wallet = {
    ...publicClient,
    account: { address: zeroAddress },
    estimateGas: vi.fn().mockResolvedValue(6n),
    getBlock: vi.fn().mockResolvedValue({ gasLimit: 20n }),
    getTransactionCount: vi.fn(async () => pendingNonce),
    sendTransaction: vi.fn(async ({ nonce }: { nonce: number }) => {
      if (nonce !== pendingNonce)
        throw new Error(`Unexpected nonce ${nonce}, wanted ${pendingNonce}`);
      pendingNonce += 1;
      return numberToHex(nonce, { size: 32 });
    }),
  };

  return {
    wallet,
    receipt,
    ctx: { client: wallet as unknown as DeployClient, label: 'test wave' },
  };
}

describe('sendWave', () => {
  const call = { name: 'call', to: zeroAddress, data: '0x' } as const;

  afterEach(() => vi.useRealTimers());

  it('reads the pending nonce again after a transaction lands between chunks', async () => {
    const { ctx, receipt, wallet } = waveClient();
    receipt.mockImplementationOnce(async () => {
      await wallet.sendTransaction({ nonce: 1 });
      return { status: '0x1' };
    });

    const result = await sendWave(ctx, { first: call, second: call });

    expect(result.second.transactionHash).toBe(numberToHex(2, { size: 32 }));
  });

  it('serializes competing sends from separate clients on the same chain and account', async () => {
    const { ctx, wallet } = waveClient();
    const other = { ...ctx, client: { ...ctx.client } };

    await Promise.all([sendWave(ctx, { first: call }), sendWave(other, { second: call })]);

    expect(wallet.sendTransaction.mock.calls.map(([{ nonce }]) => nonce)).toEqual([0, 1]);
  });

  it('releases the account after a send fails', async () => {
    const { ctx, wallet } = waveClient();
    wallet.sendTransaction.mockRejectedValueOnce(new Error('send failed'));

    const failed = expect(sendWave(ctx, { first: call })).rejects.toThrow('send failed');
    await expect(sendWave(ctx, { second: call })).resolves.toHaveProperty(
      'second.transactionHash',
      numberToHex(0, { size: 32 }),
    );
    await failed;
  });

  it('clears its timers once a receipt arrives', async () => {
    vi.useFakeTimers();
    const { ctx } = waveClient();

    await sendWave(ctx, { first: call });

    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears its timers when a transaction reverts or the receipt RPC fails', async () => {
    vi.useFakeTimers();
    const { ctx, receipt } = waveClient();
    receipt.mockResolvedValueOnce({ status: '0x0' });
    await expect(sendWave(ctx, { first: call })).rejects.toThrow('reverted');
    expect(vi.getTimerCount()).toBe(0);

    receipt.mockRejectedValueOnce(new Error('RPC unavailable'));
    await expect(sendWave(ctx, { first: call })).rejects.toThrow('no receipt');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops polling when the transaction has no receipt before the deadline', async () => {
    vi.useFakeTimers();
    const { ctx, receipt } = waveClient();
    receipt.mockResolvedValue(null);

    const failed = expect(sendWave(ctx, { first: call })).rejects.toThrow(
      'no receipt after 300000ms',
    );
    await vi.advanceTimersByTimeAsync(300_000);
    await failed;

    const calls = receipt.mock.calls.length;
    expect(calls).toBeGreaterThan(1);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(receipt).toHaveBeenCalledTimes(calls);
  });

  it('ignores a missing receipt response that arrives after the deadline', async () => {
    vi.useFakeTimers();
    const { ctx, receipt } = waveClient();
    const lateReceipt = new Promise((resolve) => setTimeout(() => resolve(null), 300_001));
    receipt.mockReturnValue(lateReceipt);

    const failed = expect(sendWave(ctx, { first: call })).rejects.toThrow(
      'no receipt after 300000ms',
    );
    await vi.advanceTimersByTimeAsync(302_000);
    await failed;

    expect(receipt).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('chunkByGas', () => {
  it('keeps a wave that fits the budget in one chunk', () => {
    expect(chunkByGas(['a', 'b', 'c'], [5n, 5n, 5n], 15n)).toEqual([[0, 1, 2]]);
  });

  it('starts a new chunk before the budget would be exceeded, keeping order', () => {
    expect(chunkByGas(['a', 'b', 'c', 'd'], [6n, 6n, 6n, 1n], 12n)).toEqual([
      [0, 1],
      [2, 3],
    ]);
  });

  it('gives a transaction over the budget a chunk of its own', () => {
    expect(chunkByGas(['a', 'b', 'c'], [1n, 20n, 1n], 10n)).toEqual([[0], [1], [2]]);
  });

  it('returns no chunks for an empty wave', () => {
    expect(chunkByGas([], [], 10n)).toEqual([]);
  });
});
