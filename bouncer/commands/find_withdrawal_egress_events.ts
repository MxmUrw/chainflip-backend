import { ApiPromise, WsProvider } from '@polkadot/api';

const ENDPOINT = 'wss://mainnet-archive.chainflip.io';

// Change this to the block hash you want to start walking backwards from
const START_BLOCK_HASH =
  process.argv[2] ?? '0x0000000000000000000000000000000000000000000000000000000000000000';

const MAX_BLOCKS = parseInt(process.argv[3] ?? '100', 10);

async function main() {
  if (process.argv.length < 3) {
    console.error('Usage: pnpm tsx commands/find_withdrawal_egress_events.ts <block_hash> [max_blocks]');
    console.error('  block_hash: The block hash to start walking backwards from');
    console.error('  max_blocks: Maximum number of blocks to walk (default: 100)');
    process.exit(1);
  }

  console.log(`Connecting to ${ENDPOINT}...`);
  const api = await ApiPromise.create({
    provider: new WsProvider(ENDPOINT),
    noInitWarn: true,
  });

  console.log(`Starting at block: ${START_BLOCK_HASH}`);
  console.log(`Walking backwards up to ${MAX_BLOCKS} blocks\n`);

  let currentHash = START_BLOCK_HASH;
  let blocksProcessed = 0;
  let eventsFound = 0;

  while (blocksProcessed < MAX_BLOCKS) {
    const header = await api.rpc.chain.getHeader(currentHash);
    const blockNumber = header.number.toNumber();

    const apiAt = await api.at(currentHash);
    const rawEvents = await apiAt.query.system.events();

    for (const record of rawEvents as any) {
      const { event } = record;
      if (
        event.section === 'liquidityProvider' &&
        event.method === 'WithdrawalEgressScheduled'
      ) {
        eventsFound++;
        const data = event.data.toHuman();
        console.log(`[Block #${blockNumber}] ${currentHash}`);
        console.log(`  EgressId: ${JSON.stringify(data.egressId)}`);
        console.log(`  Asset: ${data.asset}`);
        console.log(`  Amount: ${data.amount}`);
        console.log(`  Destination: ${JSON.stringify(data.destinationAddress)}`);
        console.log(`  Fee: ${data.fee}`);
        console.log();
      }
    }

    if (blocksProcessed % 50 === 0 && blocksProcessed > 0) {
      console.log(`... processed ${blocksProcessed} blocks (now at #${blockNumber}) ...`);
    }

    currentHash = header.parentHash.toString();
    blocksProcessed++;
  }

  console.log(`\nDone. Processed ${blocksProcessed} blocks, found ${eventsFound} WithdrawalEgressScheduled events.`);
  await api.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
