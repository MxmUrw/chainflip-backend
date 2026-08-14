import {
  assethubSigningMutex,
  sleep,
  amountToFineAmount,
  assetDecimals,
  getHubAssetId,
  Asset,
} from 'shared/utils';
import { aliceKeyringPair } from 'shared/polkadot_keyring';
import { DisposableApiPromise, getAssethubApi } from 'shared/utils/substrate';
import { Logger } from 'shared/utils/logger';
import { SubmittableExtrinsic } from '@polkadot/api/types';
import { ISubmittableResult } from '@polkadot/types/types';
import type { DispatchError, EventRecord } from '@polkadot/types/interfaces/system';

let nextAliceNonce: number | undefined;

async function allocateAliceNonce(): Promise<number> {
  const alice = await aliceKeyringPair();
  await using assethub = await getAssethubApi();
  return assethubSigningMutex.runExclusive(async () => {
    if (nextAliceNonce === undefined) {
      nextAliceNonce = (await assethub.rpc.system.accountNextIndex(alice.address)).toNumber();
    }
    return nextAliceNonce++;
  });
}

const MAX_ATTEMPTS = 5;
// The fork-aware tx pool can strand a watched transaction indefinitely on a healthy, authoring
// chain (observed in CI: a tx sat outside any block for 90s, then went Invalid, while its tip-bumped
// resubmission was included within a second). So don't watch a submission forever: if it hasn't
// reached a block by this deadline, give up on it and resubmit.
const INCLUSION_TIMEOUT_MS = 30_000;
const FINALIZATION_RETRY_INTERVAL_MS = 30_000;
const FINALIZED_BLOCK_POLL_INTERVAL_MS = 1_000;
// Each retry re-signs the same transfer with a higher tip. sr25519 signatures are
// non-deterministic, so a resubmission is a *replacement* of the (possibly still pooled) previous
// attempt and needs strictly higher priority to be accepted; without the tip bump a retry against
// a still-pooled attempt is rejected with "1014: Priority is too low". The amounts are negligible
// (10000 planck = 1e-6 DOT).
const TIP_STEP = 10_000;

// A permanently failed transfer would leave a nonce gap that strands every higher-nonce transfer
// still waiting to finalize, so before giving up we try to fill the gap with a no-op remark. It
// out-tips all transfer attempts, so it can replace one that is stuck-but-still-pooled; if the
// original transfer wins the race and lands anyway, that's also fine.
async function fillNonceGap(logger: Logger, nonce: number) {
  try {
    const alice = await aliceKeyringPair();
    await using assethub = await getAssethubApi();
    await assethubSigningMutex.runExclusive(async () => {
      await assethub.tx.system
        .remark('bouncer nonce gap fill')
        .signAndSend(alice, { nonce, tip: MAX_ATTEMPTS * TIP_STEP });
    });
  } catch (e) {
    logger.warn(`Failed to fill assethub nonce gap at ${nonce}: ${e}`);
  }
}

// the signer is always `//Alice`
export async function submitHubExtrinsic(
  logger: Logger,
  extrinsic: (api: DisposableApiPromise) => SubmittableExtrinsic<'promise', ISubmittableResult>,
  extrinsicName: string,
  expectedEvent?: { pallet: string; name: string },
): Promise<{ txHash: string; eventData?: unknown }> {
  const alice = await aliceKeyringPair();
  await using assethubApi = await getAssethubApi();

  // The nonce is pinned for the lifetime of this transfer and reused by every retry. Retrying
  // with a fresh nonce is what caused double-deposits in the past, when a retracted tx got
  // re-included on a later block alongside its replacement.
  const nonce = await allocateAliceNonce();

  const runSignAndSubmit = async (
    tip: number,
    resolve: (result: { txHash: string; eventData?: unknown }) => void,
    reject: (error: Error) => void,
  ) => {
    const tx = extrinsic(assethubApi);
    const txHash = tx.hash.toString();
    let done = false;
    let inBlock = false;
    let inclusionTimer: ReturnType<typeof setTimeout> | undefined;
    // Assigned when signAndSend resolves; the deadline is only armed after that, and status
    // callbacks only fire once the subscription exists.
    let unsubscribe: () => void;

    // The deadline is armed whenever the transaction is not in a block: on initial submission,
    // and again if the block it made it into is retracted. It is disarmed while the transaction
    // is in a block, so slow finalization doesn't trigger a false retry.
    const armInclusionDeadline = () => {
      clearTimeout(inclusionTimer);
      inclusionTimer = setTimeout(() => {
        if (!done && !inBlock) {
          done = true;
          unsubscribe();
          reject(
            new Error(
              `Transaction not included within ${INCLUSION_TIMEOUT_MS / 1000}s of submission`,
            ),
          );
        }
      }, INCLUSION_TIMEOUT_MS);
    };

    unsubscribe = await tx.signAndSend(alice, { nonce, tip }, (result) => {
      if (result.status.isInBlock || result.status.isFinalized) {
        inBlock = true;
        clearTimeout(inclusionTimer);
      }
      if (result.status.isRetracted) {
        inBlock = false;
        armInclusionDeadline();
      }
      if (result.dispatchError !== undefined) {
        done = true;
        clearTimeout(inclusionTimer);
        if (result.dispatchError.isModule) {
          const decoded = assethubApi.registry.findMetaError(result.dispatchError.asModule);
          const { docs, name, section } = decoded;
          unsubscribe();
          reject(new Error(`${section}.${name}: ${docs.join(' ')}`));
        } else {
          unsubscribe();
          reject(new Error('Error: ' + result.dispatchError.toString()));
        }
      }
      if (result.status.isFinalized) {
        done = true;
        clearTimeout(inclusionTimer);
        unsubscribe();

        if (expectedEvent) {
          const eventData = result.findRecord(expectedEvent.pallet, expectedEvent.name);
          if (eventData === undefined) {
            logger.warn(
              `Error: extrinsic ${extrinsicName} submitted successfully, but expected event ${expectedEvent.pallet}.${expectedEvent.name} was not emitted.`,
            );
          }
          resolve({ txHash, eventData: eventData?.event.data });
        } else {
          resolve({ txHash });
        }
      }
      if (result.status.isInvalid) {
        done = true;
        clearTimeout(inclusionTimer);
        unsubscribe();
        reject(new Error('Transaction is invalid'));
      }
      // Only give up (and resubmit, with the pinned nonce) on terminal states where the tx
      // definitely won't be applied. `isRetracted` is deliberately NOT terminal, but it re-arms
      // the inclusion deadline above so a retracted tx gets a bounded window to re-enter a block.
      if (result.status.isDropped || result.status.isUsurped || result.status.isFinalityTimeout) {
        done = true;
        clearTimeout(inclusionTimer);
        unsubscribe();
        reject(new Error(`Transaction was ${result.status.type.toLowerCase()}`));
      }
    });
    // The callback can fire before signAndSend resolves, so only arm if the transaction isn't
    // already in a block.
    if (!done && !inBlock) {
      armInclusionDeadline();
    }
  };

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      return await new Promise<{ txHash: string; eventData?: unknown }>((resolve, reject) => {
        assethubSigningMutex
          .runExclusive(() => runSignAndSubmit(attempt * TIP_STEP, resolve, reject))
          .catch(reject);
      });
    } catch (e) {
      logger.warn(`Error submitting extrinsic ${extrinsicName} (nonce ${nonce}): ${e}`);
      if (attempt >= MAX_ATTEMPTS - 1) {
        await fillNonceGap(logger, nonce);
        throw e;
      }
      await sleep(2000); // wait before retrying
    }
  }

  // this case is impossible as we throw above
  return {
    txHash: '',
  };
}

type HubExtrinsicResult = { txHash: string; eventData?: unknown };

async function scanFinalizedHubBlocks(
  assethubApi: DisposableApiPromise,
  candidateHashes: Set<string>,
  nextBlockNumber: number,
): Promise<{ nextBlockNumber: number; finalized?: { txHash: string; events: EventRecord[] } }> {
  const finalizedHead = await assethubApi.rpc.chain.getFinalizedHead();
  const finalizedHeader = await assethubApi.rpc.chain.getHeader(finalizedHead);
  const lastFinalizedBlock = finalizedHeader.number.toNumber();
  let blockNumber = nextBlockNumber;

  for (; blockNumber <= lastFinalizedBlock; blockNumber++) {
    const blockHash = await assethubApi.rpc.chain.getBlockHash(blockNumber);
    const signedBlock = await assethubApi.rpc.chain.getBlock(blockHash);
    const extrinsicIndex = signedBlock.block.extrinsics.findIndex((candidate) =>
      candidateHashes.has(candidate.hash.toHex()),
    );

    if (extrinsicIndex !== -1) {
      const events = (await (
        await assethubApi.at(blockHash)
      ).query.system.events()) as unknown as EventRecord[];
      return {
        nextBlockNumber: blockNumber + 1,
        finalized: {
          txHash: signedBlock.block.extrinsics[extrinsicIndex].hash.toHex(),
          events: events.filter(
            (record) =>
              record.phase.isApplyExtrinsic &&
              record.phase.asApplyExtrinsic.toNumber() === extrinsicIndex,
          ),
        },
      };
    }
  }

  return { nextBlockNumber: blockNumber };
}

function decodeFinalizedHubResult(
  assethubApi: DisposableApiPromise,
  logger: Logger,
  extrinsicName: string,
  finalized: { txHash: string; events: EventRecord[] },
  expectedEvent?: { pallet: string; name: string },
): HubExtrinsicResult {
  const failedEvent = finalized.events.find(
    ({ event }) => event.section === 'system' && event.method === 'ExtrinsicFailed',
  );
  if (failedEvent) {
    const dispatchError = failedEvent.event.data[0] as unknown as DispatchError;
    if (dispatchError.isModule) {
      const { docs, name, section } = assethubApi.registry.findMetaError(dispatchError.asModule);
      throw new Error(`${section}.${name}: ${docs.join(' ')}`);
    }
    throw new Error(`Error: ${dispatchError.toString()}`);
  }
  if (
    !finalized.events.some(
      ({ event }) => event.section === 'system' && event.method === 'ExtrinsicSuccess',
    )
  ) {
    throw new Error(`Finalized extrinsic ${finalized.txHash} has no system outcome event`);
  }

  const eventData = expectedEvent
    ? finalized.events.find(
        ({ event }) =>
          event.section === expectedEvent.pallet && event.method === expectedEvent.name,
      )?.event.data
    : undefined;
  if (expectedEvent && eventData === undefined) {
    logger.warn(
      `Error: extrinsic ${extrinsicName} submitted successfully, but expected event ${expectedEvent.pallet}.${expectedEvent.name} was not emitted.`,
    );
  }

  return expectedEvent ? { txHash: finalized.txHash, eventData } : { txHash: finalized.txHash };
}

// Alternative implementation: transaction-pool statuses are deliberately ignored. Candidates
// are submitted with one nonce, and only their presence in finalized blocks determines the result.
export async function submitHubExtrinsic2(
  logger: Logger,
  extrinsic: (api: DisposableApiPromise) => SubmittableExtrinsic<'promise', ISubmittableResult>,
  extrinsicName: string,
  expectedEvent?: { pallet: string; name: string },
): Promise<HubExtrinsicResult> {
  const alice = await aliceKeyringPair();
  await using assethubApi = await getAssethubApi();
  const nonce = await allocateAliceNonce();
  const candidateHashes = new Set<string>();
  const startingHead = await assethubApi.rpc.chain.getFinalizedHead();
  let nextBlockNumber = (await assethubApi.rpc.chain.getHeader(startingHead)).number.toNumber() + 1;
  let lastError: unknown;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      await assethubSigningMutex.runExclusive(async () => {
        const candidate = extrinsic(assethubApi);
        await candidate.signAsync(alice, { nonce, tip: attempt * TIP_STEP });
        candidateHashes.add(candidate.hash.toHex());
        await candidate.send();
      });
    } catch (error) {
      lastError = error;
      logger.warn(
        `Error submitting extrinsic ${extrinsicName} candidate ${attempt + 1} (nonce ${nonce}): ${error}`,
      );
    }

    const retryAt = Date.now() + FINALIZATION_RETRY_INTERVAL_MS;
    while (Date.now() < retryAt) {
      let finalized: { txHash: string; events: EventRecord[] } | undefined;
      try {
        const scan = await scanFinalizedHubBlocks(assethubApi, candidateHashes, nextBlockNumber);
        nextBlockNumber = scan.nextBlockNumber;
        finalized = scan.finalized;
      } catch (error) {
        lastError = error;
        logger.warn(`Error scanning finalized Asset Hub blocks for ${extrinsicName}: ${error}`);
      }
      if (finalized) {
        return decodeFinalizedHubResult(
          assethubApi,
          logger,
          extrinsicName,
          finalized,
          expectedEvent,
        );
      }

      const timeUntilRetry = retryAt - Date.now();
      if (timeUntilRetry > 0) {
        await sleep(Math.min(FINALIZED_BLOCK_POLL_INTERVAL_MS, timeUntilRetry));
      }
    }
  }

  await fillNonceGap(logger, nonce);
  throw new Error(
    `Extrinsic ${extrinsicName} did not finalize after ${MAX_ATTEMPTS} candidates (nonce ${nonce})`,
    { cause: lastError },
  );
}

export async function sendHubAsset(
  logger: Logger,
  asset: Asset,
  address: string,
  amount: string,
): Promise<string> {
  const planckAmount = parseInt(amountToFineAmount(amount, assetDecimals(asset)));

  let result;
  if (asset === 'HubDot') {
    result = await submitHubExtrinsic(
      logger,
      (api) => api.tx.balances.transferKeepAlive(address, planckAmount),
      `balances.transferKeepAlive(${address}, ${planckAmount})`,
    );
  } else if (asset === 'HubUsdc' || asset === 'HubUsdt') {
    result = await submitHubExtrinsic(
      logger,
      (api) => api.tx.assets.transferKeepAlive(getHubAssetId(asset), address, planckAmount),
      `assets.transferKeepAlive(${asset}, ${address}, ${planckAmount})`,
    );
  } else {
    throw new Error(`Unsupported hub asset type: ${asset}`);
  }
  return result.txHash;
}
