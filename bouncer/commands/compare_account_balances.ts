import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const BOUNCER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');


const BLOCK_HASH_Accounts = '0x3042f4b839f6b8a699519de0b46d3cfdcec5fd2b7403b98cc4ebfe25e41f59b7';

// 68 blocks prior
const BLOCK_HASH_A = '0xd624799dc4c56a3a0204ef824e005d8a3cdc22b791a06e03854e7c83ccaae78f';

// 48 blocks prio
// const BLOCK_HASH_A = '0xee9a5b38ab20f96512f266d1a3de3298a5377a0a428a9720dee0ed0214b6f1ba';

// 20 blocks prior
// const BLOCK_HASH_A = '0x3042f4b839f6b8a699519de0b46d3cfdcec5fd2b7403b98cc4ebfe25e41f59b7';

// parent block
const BLOCK_HASH_B = '0xe1f76def9cefaa5add6c6f9b71f05b4c7d8d4664730dda0cddf59baeec8c9660';

interface AccountResult {
  flip_balance: string;
  asset_balances: Record<string, Record<string, string>>;
  bond?: string;
  estimated_redeemable_balance?: string;
  [key: string]: unknown;
}

interface RpcResponse {
  jsonrpc: string;
  id: number;
  result: AccountResult;
}

function hexToBigInt(hex: string): bigint {
  return BigInt(hex);
}

function formatBalance(value: bigint, decimals: number = 18): string {
  const str = value.toString();
  if (str.length <= decimals) {
    return `0.${str.padStart(decimals, '0').slice(0, 6)}`;
  }
  const intPart = str.slice(0, str.length - decimals);
  const fracPart = str.slice(str.length - decimals, str.length - decimals + 6);
  return `${intPart}.${fracPart}`;
}

function getDecimals(asset: string): number {
  switch (asset) {
    case 'USDC':
    case 'USDT':
      return 6;
    case 'BTC':
    case 'WBTC':
      return 8;
    case 'DOT':
      return 10;
    case 'FLIP':
    case 'ETH':
    case 'SOL':
      return 18;
    default:
      return 18;
  }
}

interface BalanceChange {
  field: string;
  before: bigint;
  after: bigint;
  diff: bigint;
}

function compareAccount(a: AccountResult, b: AccountResult): BalanceChange[] {
  const changes: BalanceChange[] = [];

  // Compare flip_balance
  const flipA = hexToBigInt(a.flip_balance);
  const flipB = hexToBigInt(b.flip_balance);
  if (flipA !== flipB) {
    changes.push({ field: 'flip_balance', before: flipA, after: flipB, diff: flipB - flipA });
  }

  // Compare bond
  if (a.bond !== undefined && b.bond !== undefined) {
    const bondA = hexToBigInt(a.bond);
    const bondB = hexToBigInt(b.bond);
    if (bondA !== bondB) {
      changes.push({ field: 'bond', before: bondA, after: bondB, diff: bondB - bondA });
    }
  }

  // Compare asset_balances
  for (const chain of Object.keys(a.asset_balances)) {
    const chainA = a.asset_balances[chain] ?? {};
    const chainB = b.asset_balances[chain] ?? {};
    for (const asset of new Set([...Object.keys(chainA), ...Object.keys(chainB)])) {
      const valA = hexToBigInt(chainA[asset] ?? '0x0');
      const valB = hexToBigInt(chainB[asset] ?? '0x0');
      if (valA !== valB) {
        changes.push({
          field: `${chain}.${asset}`,
          before: valA,
          after: valB,
          diff: valB - valA,
        });
      }
    }
  }

  return changes;
}

function main() {
  const accountIds: string[] = JSON.parse(
    fs.readFileSync(path.join(BOUNCER_DIR, `account_ids-${BLOCK_HASH_Accounts}.json`), 'utf-8'),
  );

  const infoA: RpcResponse[] = JSON.parse(
    fs.readFileSync(path.join(BOUNCER_DIR, `account_info-${BLOCK_HASH_A}.json`), 'utf-8'),
  );
  const infoB: RpcResponse[] = JSON.parse(
    fs.readFileSync(path.join(BOUNCER_DIR, `account_info-${BLOCK_HASH_B}.json`), 'utf-8'),
  );

  // Build maps by id
  const mapA = new Map<number, AccountResult>();
  const mapB = new Map<number, AccountResult>();
  for (const r of infoA) mapA.set(r.id, r.result);
  for (const r of infoB) mapB.set(r.id, r.result);

  console.log(`Comparing ${accountIds.length} accounts between:`);
  console.log(`  A: block ${BLOCK_HASH_A.slice(0, 18)}...`);
  console.log(`  B: block ${BLOCK_HASH_B.slice(0, 18)}...`);
  console.log();

  let changedCount = 0;

  for (let i = 0; i < accountIds.length; i++) {
    const id = i + 1; // 1-based RPC id
    const accountId = accountIds[i];
    const resultA = mapA.get(id);
    const resultB = mapB.get(id);

    if (!resultA || !resultB) continue;

    const changes = compareAccount(resultA, resultB);
    if (changes.length > 0) {
      changedCount++;
      const name = (resultA as any).vanity_name || (resultB as any).vanity_name || '';
      console.log(`--- ${accountId}${name ? ` (${name})` : ''} ---`);
      for (const c of changes) {
        const decimals = c.field === 'flip_balance' || c.field === 'bond' ? 18 : getDecimals(c.field.split('.').pop()!);
        const sign = c.diff >= 0n ? '+' : '';
        console.log(
          `  ${c.field}: ${formatBalance(c.before, decimals)} -> ${formatBalance(c.after, decimals)} (${sign}${formatBalance(c.diff < 0n ? -c.diff : c.diff, decimals)}${c.diff < 0n ? ' loss' : ''})`,
        );
      }
      console.log();
    }
  }

  console.log(`Total accounts with balance changes: ${changedCount} / ${accountIds.length}`);
}

main();
